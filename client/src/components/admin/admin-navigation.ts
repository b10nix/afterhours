export type AdminCoreTab = 'overview' | 'catalog' | 'storage' | 'sources' | 'system';

export type AdminOverviewSubTab = 'summary' | 'live-ops';
export type AdminCatalogSubTab = 'lyrics' | 'vault' | 'discovery' | 'eq-presets';
export type AdminStorageSubTab = 'config' | 'hot-cache' | 'migrations' | 'inventory';
export type AdminSystemSubTab = 'emergency' | 'audit' | 'security' | 'users';

export type AdminSubTab =
  | AdminOverviewSubTab
  | AdminCatalogSubTab
  | AdminStorageSubTab
  | AdminSystemSubTab;

export type AdminHealthStatus = 'healthy' | 'degraded' | 'error' | 'loading' | 'unknown';

export interface AdminSectionRefreshState {
  loading: boolean;
  status?: AdminHealthStatus;
  statusLabel?: string;
}

export interface AdminSectionProps {
  refreshToken?: number;
  hideSectionHeader?: boolean;
  onRefreshStateChange?: (state: AdminSectionRefreshState) => void;
}

export interface AdminSubTabConfig {
  id: AdminSubTab;
  label: string;
}

export interface AdminCoreTabConfig {
  id: AdminCoreTab;
  label: string;
  defaultSub: AdminSubTab | null;
  subTabs: AdminSubTabConfig[];
}

export const ADMIN_CORE_TABS: readonly AdminCoreTabConfig[] = [
  {
    id: 'overview',
    label: 'Overview',
    defaultSub: 'summary',
    subTabs: [
      { id: 'summary', label: 'Summary' },
      { id: 'live-ops', label: 'Live Ops' },
    ],
  },
  {
    id: 'catalog',
    label: 'Catalog',
    defaultSub: 'lyrics',
    subTabs: [
      { id: 'lyrics', label: 'Lyrics' },
      { id: 'vault', label: 'Telegram Vault' },
      { id: 'discovery', label: 'Discovery' },
      { id: 'eq-presets', label: 'EQ Presets' },
    ],
  },
  {
    id: 'storage',
    label: 'Storage',
    defaultSub: 'config',
    subTabs: [
      { id: 'config', label: 'Storage' },
      { id: 'hot-cache', label: 'Hot Cache' },
      { id: 'migrations', label: 'Migrations' },
      { id: 'inventory', label: 'Inventory' },
    ],
  },
  {
    id: 'sources',
    label: 'Sources',
    defaultSub: null,
    subTabs: [],
  },
  {
    id: 'system',
    label: 'System',
    defaultSub: 'emergency',
    subTabs: [
      { id: 'emergency', label: 'Emergency' },
      { id: 'audit', label: 'Audit Logs' },
      { id: 'security', label: 'Security' },
      { id: 'users', label: 'Users' },
    ],
  },
] as const;

export interface ResolvedAdminDestination {
  tab: AdminCoreTab;
  sub: AdminSubTab | null;
}

export const LEGACY_ADMIN_TAB_MAP: Readonly<Record<string, ResolvedAdminDestination>> = {
  overview: { tab: 'overview', sub: 'summary' },
  'live-ops': { tab: 'overview', sub: 'live-ops' },
  lyrics: { tab: 'catalog', sub: 'lyrics' },
  vault: { tab: 'catalog', sub: 'vault' },
  discovery: { tab: 'catalog', sub: 'discovery' },
  'eq-presets': { tab: 'catalog', sub: 'eq-presets' },
  storage: { tab: 'storage', sub: 'config' },
  'hot-cache': { tab: 'storage', sub: 'hot-cache' },
  migrations: { tab: 'storage', sub: 'migrations' },
  inventory: { tab: 'storage', sub: 'inventory' },
  sources: { tab: 'sources', sub: null },
  providers: { tab: 'sources', sub: null },
  emergency: { tab: 'system', sub: 'emergency' },
  audit: { tab: 'system', sub: 'audit' },
  security: { tab: 'system', sub: 'security' },
  users: { tab: 'system', sub: 'users' },
  settings: { tab: 'overview', sub: 'live-ops' },
};

const CORE_TAB_BY_ID: Record<AdminCoreTab, AdminCoreTabConfig> = {
  overview: ADMIN_CORE_TABS[0],
  catalog: ADMIN_CORE_TABS[1],
  storage: ADMIN_CORE_TABS[2],
  sources: ADMIN_CORE_TABS[3],
  system: ADMIN_CORE_TABS[4],
};

export function getCoreTabConfig(tab: AdminCoreTab): AdminCoreTabConfig {
  return CORE_TAB_BY_ID[tab];
}

export function isValidCoreTab(value: string | null | undefined): value is AdminCoreTab {
  return (
    value === 'overview' ||
    value === 'catalog' ||
    value === 'storage' ||
    value === 'sources' ||
    value === 'system'
  );
}

export interface ResolvedAdminRoute extends ResolvedAdminDestination {
  wasLegacyOrNormalized: boolean;
}

export function resolveAdminRoute(searchParams: URLSearchParams): ResolvedAdminRoute {
  const rawTab = (searchParams.get('tab') || '').trim().toLowerCase();
  const rawSub = (searchParams.get('sub') || '').trim().toLowerCase();

  if (!rawTab) {
    return {
      tab: 'overview',
      sub: 'summary',
      wasLegacyOrNormalized: false,
    };
  }

  // Handle legacy standalone tab mappings first when no sub-view override matches core tabs
  if (rawTab === 'storage' && !rawSub) {
    return {
      tab: 'storage',
      sub: 'config',
      wasLegacyOrNormalized: true,
    };
  }

  if (rawTab === 'overview' && !rawSub) {
    return {
      tab: 'overview',
      sub: 'summary',
      wasLegacyOrNormalized: Boolean(searchParams.get('sub')),
    };
  }

  if (isValidCoreTab(rawTab)) {
    const config = CORE_TAB_BY_ID[rawTab];
    if (config.subTabs.length === 0) {
      return {
        tab: rawTab,
        sub: null,
        wasLegacyOrNormalized: Boolean(rawSub),
      };
    }

    const matchingSub = config.subTabs.find((item) => item.id === rawSub);
    if (matchingSub) {
      return {
        tab: rawTab,
        sub: matchingSub.id,
        wasLegacyOrNormalized: false,
      };
    }

    // Support legacy ?tab=storage&sub=... fallback or invalid sub normalization
    return {
      tab: rawTab,
      sub: config.defaultSub,
      wasLegacyOrNormalized: Boolean(rawSub) || rawTab === 'catalog' || rawTab === 'system',
    };
  }

  const legacyMatch = LEGACY_ADMIN_TAB_MAP[rawTab];
  if (legacyMatch) {
    return {
      tab: legacyMatch.tab,
      sub: legacyMatch.sub,
      wasLegacyOrNormalized: true,
    };
  }

  return {
    tab: 'overview',
    sub: 'summary',
    wasLegacyOrNormalized: true,
  };
}

export function resolveLegacySection(section: string): ResolvedAdminDestination {
  const normalized = (section || '').trim().toLowerCase();
  if (LEGACY_ADMIN_TAB_MAP[normalized]) {
    return LEGACY_ADMIN_TAB_MAP[normalized];
  }
  if (isValidCoreTab(normalized)) {
    const cfg = CORE_TAB_BY_ID[normalized];
    return { tab: normalized, sub: cfg.defaultSub };
  }
  // Also accept "core/sub" notation if passed internally
  if (normalized.includes('/')) {
    const [corePart, subPart] = normalized.split('/', 2);
    if (isValidCoreTab(corePart)) {
      const cfg = CORE_TAB_BY_ID[corePart];
      const matched = cfg.subTabs.find((s) => s.id === subPart);
      return { tab: corePart, sub: matched ? matched.id : cfg.defaultSub };
    }
  }
  return { tab: 'overview', sub: 'summary' };
}

export function buildAdminSearchParams(
  tab: AdminCoreTab,
  sub: AdminSubTab | null,
): URLSearchParams {
  const params = new URLSearchParams();
  params.set('tab', tab);
  const cfg = CORE_TAB_BY_ID[tab];
  if (cfg.subTabs.length > 0) {
    const validSub = cfg.subTabs.find((s) => s.id === sub)?.id ?? cfg.defaultSub;
    if (validSub) {
      params.set('sub', validSub);
    }
  }
  return params;
}
