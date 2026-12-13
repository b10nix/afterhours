// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminPage } from './AdminPage';
import { RootLayout } from '../components/layout/RootLayout';
import { AdminGuard } from '../components/admin/AdminGuard';
import {
  LEGACY_ADMIN_TAB_MAP,
  resolveAdminRoute,
  resolveLegacySection,
} from '../components/admin/admin-navigation';
import { adminApi } from '../api/admin.api';
import { adminStorageApi } from '../api/admin-storage.api';
import { adminOpsApi } from '../api/admin-ops.api';
import { adminMusicSourcesApi } from '../api/admin-music-sources.api';
import { adminAuthApi } from '../api/admin-auth.api';
import { vaultApi } from '../api/vault.api';
import { adminDiscoveryApi } from '../api/discovery.api';
import { adminEqApi } from '../api/eq.api';
import { adminUsersApi } from '../api/admin-users.api';
import { useAuthStore } from '../stores/auth.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../components/telegram/TelegramBackButton', () => ({
  TelegramBackButton: () => <div data-testid="telegram-back-button-mock" />,
}));
vi.mock('../components/layout/TopBar', () => ({
  TopBar: () => <div data-testid="consumer-topbar-mock" />,
}));
vi.mock('../components/layout/Sidebar', () => ({
  Sidebar: () => <div data-testid="consumer-sidebar-mock" />,
}));
vi.mock('../components/layout/BottomNav', () => ({
  BottomNav: () => <div data-testid="consumer-bottomnav-mock" />,
}));
vi.mock('../components/common/Toaster', () => ({
  Toaster: () => <div data-testid="global-toaster-mock" />,
}));
vi.mock('../components/theme/ThemeOnboardingModal', () => ({
  ThemeOnboardingModal: () => null,
}));
vi.mock('../components/telegram/TelegramLoginModal', () => ({
  TelegramLoginModal: () => null,
}));
vi.mock('../components/player', () => ({
  MiniPlayer: () => null,
  FullPlayer: () => null,
  PlayerErrorBoundary: ({ children }: { children: any }) => <>{children}</>,
  TwinModal: () => null,
}));

function LocationSearchProbe() {
  const loc = useLocation();
  return (
    <div data-testid="location-probe">
      {loc.pathname}
      {loc.search}
    </div>
  );
}

const flush = async (ms = 0) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

describe('AdminPage — 5 Core Tabs, Legacy Routes, Single Header, Overview & Live Ops', () => {
  let container: HTMLDivElement;
  let root: Root;

  const byTestId = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = document.body.querySelector(`[data-testid="${id}"]`);
    if (!el) throw new Error(`Missing element [data-testid="${id}"]`);
    return el as T;
  };

  const queryTestId = (id: string): HTMLElement | null =>
    document.body.querySelector(`[data-testid="${id}"]`);

  beforeEach(() => {
    vi.restoreAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    useAuthStore.setState({
      initCompleted: true,
      isLoading: false,
      isAuthenticated: true,
      user: {
        id: 'admin-1',
        globalRole: 'admin',
        status: 'active',
        createdAt: '2026-01-01T00:00:00Z',
        profile: { username: 'admin', displayName: 'Admin' },
      } as any,
      initializeAuth: vi.fn(),
    });

    vi.spyOn(adminApi, 'getOverview').mockResolvedValue({
      totalUsers: 42,
      totalTracks: 310,
      storedLyricsCount: 195,
      adminOverrideCount: 12,
      enhancedCount: 80,
      standardCount: 95,
      plainCount: 20,
      activeJamCount: 3,
      generatedAt: '2026-12-13T10:00:00Z',
    });
    vi.spyOn(adminApi, 'listLyricsCatalog').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 12,
      totalPages: 1,
    });
    vi.spyOn(adminApi, 'getAuditHistory').mockResolvedValue({
      items: [],
    });

    vi.spyOn(adminStorageApi, 'getConfig').mockResolvedValue({
      policy: { vaultTarget: 'local_disk', hotCacheTarget: 'local_disk' },
      version: 3,
      updatedAt: '2026-12-13T09:00:00Z',
      availability: {
        localDisk: { available: true, freeBytes: 50e9, totalBytes: 100e9 },
        r2Vault: { configured: true, available: true, bucket: 'vault-bkt', error: null },
        r2HotCache: { configured: true, available: true, bucket: 'hc-bkt', error: null },
      },
    });
    vi.spyOn(adminStorageApi, 'getHealth').mockResolvedValue({
      localDisk: {
        backend: 'local_disk',
        accessible: true,
        latencyMs: 2,
        totalBytes: 100e9,
        freeBytes: 50e9,
      },
      r2Vault: {
        configured: true,
        ok: true,
        status: 'healthy',
        bucket: 'vault-bkt',
        latencyMs: 42,
        error: null,
      },
      r2HotCache: {
        configured: true,
        ok: true,
        status: 'healthy',
        bucket: 'hc-bkt',
        latencyMs: 39,
        error: null,
      },
      checkedAt: '2026-12-13T10:00:00Z',
    });
    vi.spyOn(adminStorageApi, 'listHotCache').mockResolvedValue({
      items: [],
      total: 14,
      page: 1,
      limit: 20,
      totalPages: 1,
      summary: { totalEntries: 14, totalBytes: 256_000_000, pinnedCount: 4, activeStreamCount: 1 },
    } as any);
    vi.spyOn(adminStorageApi, 'listMigrations').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 15,
      totalPages: 1,
    });
    vi.spyOn(adminStorageApi, 'getInventory').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 25,
      totalPages: 1,
      collectedAt: '2026-12-13T10:00:00Z',
      r2Error: null,
      summary: {
        localCount: 0,
        r2Count: 0,
        activeCount: 0,
        retainedSourceCount: 0,
        missingCount: 0,
        orphanCount: 0,
      },
    } as any);

    vi.spyOn(adminOpsApi, 'getStreams').mockResolvedValue({
      activeCount: 1,
      stuckCount: 1,
      collectedAt: '2026-12-13T10:00:00Z',
      streams: [
        {
          roomId: 'room-alpha',
          sessionType: 'jam',
          pid: 4512,
          streamGeneration: 2,
          bitrateKbps: 192,
          isPlaying: true,
          isPaused: false,
          isStuck: true,
          stuckReason: 'No packets for 30s',
          startedAt: Date.now() - 120_000,
          uptimeMs: 120_000,
          lastActivityAt: Date.now() - 35_000,
          initSegmentAtMs: 120,
          firstMediaFragmentAtMs: 240,
          hotCacheEntryId: null,
          listenerCount: 2,
          commandSummary: null,
        },
      ],
    });
    vi.spyOn(adminOpsApi, 'getTelemetry').mockResolvedValue({
      scopeNote: 'Scoped telemetry',
      collectedAt: '2026-12-13T10:00:00Z',
      process: {
        pid: 101,
        nodeVersion: 'v22.14.0',
        uptimeSeconds: 3600,
        memoryBytes: {
          rss: 210_000_000,
          heapTotal: 110_000_000,
          heapUsed: 75_000_000,
          external: 4_000_000,
          arrayBuffers: 1_000_000,
        },
        cpuMicros: { user: 1000, system: 500 },
      },
      host: {
        platform: 'linux',
        arch: 'x64',
        cpuCount: 4,
        loadAvg1m: 0.45,
        loadAvg5m: 0.35,
        loadAvg15m: 0.25,
        totalMemoryBytes: 8_000_000_000,
        freeMemoryBytes: 3_500_000_000,
      },
      containerCgroup: {
        available: true,
        version: 'v2',
        memoryCurrentBytes: 420_000_000,
        memoryLimitBytes: 2_000_000_000,
        cpuUsageMicros: 45_200_000,
        limitation: null,
      },
      eventLoop: {
        lagMinMs: 1,
        lagMeanMs: 3,
        lagP95Ms: 8,
        lagMaxMs: 15,
        utilization: 0.246,
      },
    });
    vi.spyOn(adminOpsApi, 'getTelemetryHistory').mockResolvedValue({
      sampleIntervalMs: 5000,
      windowSeconds: 900,
      maxSamples: 180,
      cpuSource: 'process_fallback',
      effectiveCpuCores: 4,
      scopeNote: 'Metrics reflect Node.js process.',
      samples: [],
    });
    vi.spyOn(adminOpsApi, 'getMonitoring').mockResolvedValue({
      database: { status: 'healthy' },
      redis: { mode: 'connected', status: 'healthy' },
      storage: { r2Vault: { status: 'healthy' }, r2HotCache: { status: 'healthy' } },
    });
    vi.spyOn(adminOpsApi, 'getBackups').mockResolvedValue({ backups: [], summary: {}, retention: {} });
    vi.spyOn(adminOpsApi, 'getRateLimits').mockResolvedValue({ enabled: true, rules: { auth: { limit: 20 } } });
    vi.spyOn(adminOpsApi, 'getAlerts').mockResolvedValue({ enabled: false });
    vi.spyOn(adminOpsApi, 'getCookies').mockResolvedValue({ providers: [], checkedAt: '2026-12-13T10:00:00Z' });
    vi.spyOn(adminOpsApi, 'getPotHealth').mockResolvedValue({
      isEnabled: true,
      isHealthy: true,
      providerUrl: 'http://bgutil-pot:4416',
      version: '1.2.3',
      lastCheckedAt: Date.now(),
      latencyMs: 18,
      errorCategory: null,
    });
    vi.spyOn(adminOpsApi, 'getSwitches').mockResolvedValue({
      vaultOnlyMode: { enabled: false, reason: null, updatedAt: null },
      maintenanceMode: { enabled: false, reason: null, updatedAt: null },
    });
    vi.spyOn(adminOpsApi, 'getAuditLogs').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      limit: 25,
      totalPages: 1,
    });
    vi.spyOn(adminMusicSourcesApi, 'getOverview').mockResolvedValue({
      policy: { vaultEnabled: true, deezerEnabled: true, soundcloudEnabled: true, youtubeMode: 'on' },
      version: 2,
      updatedAt: '2026-12-13T10:00:00Z',
      sources: [],
    });
    vi.spyOn(adminAuthApi, 'getMe').mockResolvedValue({
      authenticated: true,
      authMethod: 'telegram',
      passwordConfigured: true,
      sessionId: null,
    });
    vi.spyOn(adminAuthApi, 'listSessions').mockResolvedValue({ sessions: [] });
    vi.spyOn(adminUsersApi, 'listUsers').mockResolvedValue({ items: [], total: 0, page: 1, totalPages: 1 } as any);
    vi.spyOn(vaultApi, 'getStatus').mockResolvedValue({ telegramVault: { connectionState: 'connected', channelInfo: { accessConfirmed: true } } } as any);
    vi.spyOn(vaultApi, 'getInventorySummary').mockResolvedValue({ checkpoint: { isScanning: false, status: 'idle', totalMessagesScanned: 0, channelTotalMessages: 0 } } as any);
    vi.spyOn(vaultApi, 'listInventory').mockResolvedValue({ items: [], total: 0, page: 1, totalPages: 1 } as any);
    vi.spyOn(adminDiscoveryApi, 'getConfig').mockResolvedValue({
      draft: { trendingSongs: { source: 'custom', limit: 12, customItems: [] }, trendingAlbums: { source: 'custom', limit: 12, customItems: [] } },
      published: null,
      isPublished: false,
      publishedAt: null,
    } as any);
    vi.spyOn(adminDiscoveryApi, 'searchCatalogTracks').mockResolvedValue([]);
    vi.spyOn(adminEqApi, 'listAllPresets').mockResolvedValue([]);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const renderAdmin = async (initialUrl = '/admin') => {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={[initialUrl]}>
          <LocationSearchProbe />
          <Routes>
            <Route
              path="/admin"
              element={
                <AdminGuard>
                  <AdminPage />
                </AdminGuard>
              }
            />
            <Route path="/admin/vault" element={<div data-testid="standalone-vault-route">Vault Route</div>} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush(15);
  };

  it('renders exactly five core tabs with contextual sub-views and omits standalone Providers/Settings tabs', async () => {
    await renderAdmin('/admin');

    const tabButtons = document.body.querySelectorAll('[data-testid^="admin-core-tab-"]');
    expect(tabButtons).toHaveLength(5);
    expect(Array.from(tabButtons).map((b) => b.textContent?.trim())).toEqual([
      'Overview',
      'Catalog',
      'Storage',
      'Sources',
      'System',
    ]);
    expect(queryTestId('admin-nav-providers')).toBeNull();
    expect(queryTestId('admin-nav-settings')).toBeNull();

    // Overview sub-views
    expect(byTestId('admin-sub-tab-summary')).toBeTruthy();
    expect(byTestId('admin-sub-tab-live-ops')).toBeTruthy();

    // Switch to Sources -> zero nested sub-tabs
    await act(async () => {
      byTestId('admin-core-tab-sources').click();
    });
    await flush(15);
    expect(queryTestId('admin-sub-tabs')).toBeNull();
    expect(byTestId('admin-music-sources-section')).toBeTruthy();

    // Switch to System -> 4 sub-views including Users
    await act(async () => {
      byTestId('admin-core-tab-system').click();
    });
    await flush(15);
    expect(byTestId('admin-sub-tab-emergency')).toBeTruthy();
    expect(byTestId('admin-sub-tab-audit')).toBeTruthy();
    expect(byTestId('admin-sub-tab-security')).toBeTruthy();
    expect(byTestId('admin-sub-tab-users')).toBeTruthy();
  });

  it('resolves all 17 legacy ?tab= values deterministically', async () => {
    const expectedEntries = Object.entries(LEGACY_ADMIN_TAB_MAP);
    expect(expectedEntries).toHaveLength(17);

    for (const [legacyTab, expected] of expectedEntries) {
      const resolved = resolveAdminRoute(new URLSearchParams(`tab=${legacyTab}`));
      expect({ tab: resolved.tab, sub: resolved.sub }).toEqual(expected);
      expect(resolveLegacySection(legacyTab)).toEqual(expected);
    }

    await renderAdmin('/admin?tab=settings');
    expect(byTestId('location-probe').textContent).toBe('/admin?tab=overview&sub=live-ops');
    expect(byTestId('admin-live-ops-section')).toBeTruthy();

    // Unmount and render fresh MemoryRouter for next legacy URL check
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    await renderAdmin('/admin?tab=providers');
    expect(byTestId('location-probe').textContent).toBe('/admin?tab=sources');
    expect(byTestId('admin-music-sources-section')).toBeTruthy();
  });

  it('suppresses consumer TopBar inside RootLayout on /admin while keeping TelegramBackButton and Toaster, and allows both Admin auth flows', async () => {
    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <RootLayout>
            <AdminGuard>
              <AdminPage />
            </AdminGuard>
          </RootLayout>
        </MemoryRouter>,
      );
    });
    await flush(15);

    expect(queryTestId('consumer-topbar-mock')).toBeNull();
    expect(byTestId('telegram-back-button-mock')).toBeTruthy();
    expect(byTestId('global-toaster-mock')).toBeTruthy();
    expect(byTestId('admin-header')).toBeTruthy();

    // Also verify browser Web Admin cookie flow when Telegram user is not an admin
    useAuthStore.setState({
      initCompleted: true,
      isLoading: false,
      isAuthenticated: false,
      user: null,
    });
    vi.spyOn(adminAuthApi, 'getMe').mockResolvedValue({
      authenticated: true,
      authMethod: 'web_admin',
      passwordConfigured: true,
      sessionId: 'sess-web-1',
    });

    act(() => {
      root.render(
        <MemoryRouter initialEntries={['/admin']}>
          <AdminGuard>
            <div data-testid="web-admin-protected">Protected</div>
          </AdminGuard>
        </MemoryRouter>,
      );
    });
    await flush(15);
    expect(byTestId('web-admin-protected')).toBeTruthy();
  });

  it('renders single Admin Header with non-hardcoded derived status and coordinates non-overlapping Refresh across sub-views', async () => {
    await renderAdmin('/admin?tab=overview&sub=summary');

    // Only one Refresh button visible
    const headerRefreshButtons = document.body.querySelectorAll('[data-testid="admin-header-refresh"]');
    expect(headerRefreshButtons).toHaveLength(1);
    expect(queryTestId('dashboard-refresh-btn')).toBeNull();

    // Status badge reflects Degraded because streamsData has stuckCount=1 (not hardcoded "Live")
    const statusBadge = byTestId('admin-header-status');
    expect(statusBadge.textContent).not.toContain('Live');
    expect(statusBadge.getAttribute('data-status')).toBe('degraded');

    // Clicking Refresh triggers active sub-view refresh
    const getOverviewSpy = vi.mocked(adminApi.getOverview);
    const beforeCalls = getOverviewSpy.mock.calls.length;
    await act(async () => {
      byTestId('admin-header-refresh').click();
    });
    await flush(15);
    expect(getOverviewSpy.mock.calls.length).toBeGreaterThan(beforeCalls);

    // Overview KPI strip has 4 non-duplicate KPIs
    expect(byTestId('overview-kpi-users').textContent).toContain('42');
    expect(byTestId('overview-kpi-tracks').textContent).toContain('310');
    expect(byTestId('overview-kpi-rooms').textContent).toContain('3');
    expect(byTestId('overview-kpi-lyrics').textContent).toContain('195');
    expect(
      byTestId('overview-kpi-strip').querySelectorAll('[data-testid^="overview-kpi-"]'),
    ).toHaveLength(4);
  });

  it('renders Live Ops telemetry with Cumulative CPU Time (s), Event Loop Utilization %, Node.js Version, and Force-Stop confirmation', async () => {
    await renderAdmin('/admin?tab=overview&sub=live-ops');

    expect(byTestId('admin-live-ops-section').textContent).toContain('Cumulative CPU Time (s)');
    expect(byTestId('live-ops-cumulative-cpu').textContent).toContain('45.2 s');
    expect(byTestId('live-ops-elu').textContent).toContain('24.6%');
    expect(byTestId('live-ops-node-version').textContent).toContain('v22.14.0');

    // Mobile FFmpeg card present & Force-Stop confirmation dialog opens
    expect(byTestId('stream-card-4512')).toBeTruthy();
    const forceStopSpy = vi.spyOn(adminOpsApi, 'forceStopFfmpeg').mockResolvedValue({
      stopped: true,
      pid: 4512,
      roomId: 'room-alpha',
      sessionType: 'jam',
      reason: 'Admin stop',
    });

    await act(async () => {
      byTestId('force-stop-mobile-btn-4512').click();
    });
    await flush(5);
    expect(byTestId('admin-confirm-dialog')).toBeTruthy();
    expect(forceStopSpy).not.toHaveBeenCalled();

    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(forceStopSpy).toHaveBeenCalledWith(4512, expect.any(String));
  });

  it('keeps five main Admin tabs in a single non-wrapping horizontal strip and omits fake durations in Lyrics UI', async () => {
    vi.spyOn(adminApi, 'listLyricsCatalog').mockResolvedValue({
      items: [
        {
          trackId: 'tr-nodur',
          title: 'Ambient Silence',
          artistName: 'Test Artist',
          format: 'plain',
          isAdminOverride: false,
          durationMs: 0,
          coverUrl: null,
        } as any,
      ],
      total: 1,
      page: 1,
      limit: 12,
      totalPages: 1,
    });

    await renderAdmin('/admin?tab=catalog&sub=lyrics');

    const tabStrip = byTestId('admin-core-tabs');
    expect(tabStrip.className).toContain('flex-nowrap');
    expect(tabStrip.className).toContain('overflow-x-auto');
    expect(tabStrip.className).not.toContain('flex-wrap');
    expect(byTestId('admin-page').className).toContain('overflow-x-hidden');

    const lyricsSection = byTestId('admin-lyrics-section');
    expect(lyricsSection.textContent).toContain('Ambient Silence');
    expect(lyricsSection.textContent).not.toContain('03:00');
  });
});
