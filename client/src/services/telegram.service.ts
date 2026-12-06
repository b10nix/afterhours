/**
 * Centralized Telegram WebApp SDK Service
 * Milestone 6.1 — Telegram Mini App Integration & Mobile Runtime
 *
 * Provides a type-safe, resilient abstraction over window.Telegram.WebApp.
 * Gracefully degrades to a no-op fallback when running in a standard browser.
 */

import {
  TelegramWebApp,
  TelegramUser,
  TelegramPlatform,
  TelegramViewportChangedPayload,
  HapticImpactStyle,
  HapticNotificationType,
} from '../types/telegram.types';

export class TelegramService {
  private activeBackCallback: (() => void) | null = null;
  private viewportListeners: Set<(payload: TelegramViewportChangedPayload) => void> = new Set();
  private themeListeners: Set<() => void> = new Set();
  private activatedListeners: Set<() => void> = new Set();
  private deactivatedListeners: Set<() => void> = new Set();
  private isInitialized = false;

  private boundHandleViewportChanged = (event?: any) => {
    this.handleViewportChanged(event);
  };

  private boundHandleThemeChanged = () => {
    this.handleThemeChanged();
  };

  private boundHandleActivated = () => {
    this.handleActivated();
  };

  private boundHandleDeactivated = () => {
    this.handleDeactivated();
  };

  /**
   * Get the underlying Telegram WebApp object if present.
   */
  public getWebApp(): TelegramWebApp | null {
    if (typeof window === 'undefined') return null;
    return window.Telegram?.WebApp || null;
  }

  /**
   * Returns true if the Telegram WebApp script/object is loaded.
   */
  public isAvailable(): boolean {
    return Boolean(this.getWebApp());
  }

  /**
   * Returns true if the app is running in a live Telegram environment
   * (determined by WebApp availability and either non-empty initData or platform indicator).
   */
  public isTelegramMiniApp(): boolean {
    const tg = this.getWebApp();
    if (!tg) return false;
    // When running inside Telegram, platform is set to a valid client type
    // and/or initData is populated by the Telegram client.
    return Boolean(tg.initData && tg.initData.length > 0) || (Boolean(tg.platform) && tg.platform !== 'unknown');
  }

  /**
   * Detect current platform ('ios', 'android', 'tdesktop', 'macos', 'web', or 'browser').
   */
  public getPlatform(): TelegramPlatform | 'browser' {
    const tg = this.getWebApp();
    if (!tg || !tg.platform || tg.platform === 'unknown') {
      return 'browser';
    }
    return tg.platform as TelegramPlatform;
  }

  /**
   * Get Telegram API version (e.g. '7.10').
   */
  public getVersion(): string {
    return this.getWebApp()?.version || '0.0';
  }

  /**
   * Check if Telegram API version is at least the specified version.
   */
  public isVersionAtLeast(version: string): boolean {
    const tg = this.getWebApp();
    if (!tg || typeof tg.isVersionAtLeast !== 'function') return false;
    try {
      return tg.isVersionAtLeast(version);
    } catch {
      return false;
    }
  }

  /**
   * Get raw unparsed initData string for backend verification.
   */
  public getInitData(): string {
    return this.getWebApp()?.initData || '';
  }

  /**
   * Get Telegram User object from unparsed data (for optimistic display only).
   */
  public getUser(): TelegramUser | null {
    return this.getWebApp()?.initDataUnsafe?.user || null;
  }

  /**
   * Get Telegram Mini App start parameter from initDataUnsafe.start_param,
   * with compatibility fallback to tgWebAppStartParam query parameter.
   */
  public getStartParam(): string | null {
    const sdkParam = this.getWebApp()?.initDataUnsafe?.start_param;
    if (typeof sdkParam === 'string' && sdkParam.trim().length > 0) {
      return sdkParam.trim();
    }

    if (typeof window !== 'undefined') {
      const urlParam = new URLSearchParams(window.location.search).get('tgWebAppStartParam');
      if (typeof urlParam === 'string' && urlParam.trim().length > 0) {
        return urlParam.trim();
      }
    }

    return null;
  }

  /**
   * Get Telegram color scheme preference ('light' | 'dark').
   */
  public getColorScheme(): 'light' | 'dark' {
    return this.getWebApp()?.colorScheme || 'dark';
  }

  /**
   * Get current dynamic viewport height in pixels.
   */
  public getViewportHeight(): number {
    const tg = this.getWebApp();
    if (tg?.viewportHeight && tg.viewportHeight > 0) {
      return tg.viewportHeight;
    }
    return typeof window !== 'undefined' ? window.innerHeight : 0;
  }

  /**
   * Get current stable viewport height in pixels.
   */
  public getViewportStableHeight(): number {
    const tg = this.getWebApp();
    if (tg?.viewportStableHeight && tg.viewportStableHeight > 0) {
      return tg.viewportStableHeight;
    }
    return typeof window !== 'undefined' ? window.innerHeight : 0;
  }

  /**
   * Returns true if Telegram WebApp is expanded to maximum height.
   */
  public isExpanded(): boolean {
    return Boolean(this.getWebApp()?.isExpanded);
  }

  /**
   * Initialize Telegram WebApp SDK, configure nocturnal theme, and bind viewport sync.
   */
  public initialize(): void {
    if (typeof window === 'undefined') return;

    const tg = this.getWebApp();
    if (!tg) {
      this.syncViewportCssVariables();
      return;
    }

    try {
      tg.ready();
      tg.expand();

      // Sync Telegram chrome colors with active app theme (falling back to midnight dark #121212)
      const chromeColor = this.resolveChromeThemeColor();
      if (typeof tg.setHeaderColor === 'function') {
        tg.setHeaderColor(chromeColor);
      }
      if (typeof tg.setBackgroundColor === 'function') {
        tg.setBackgroundColor(chromeColor);
      }
      if (typeof tg.setBottomBarColor === 'function') {
        tg.setBottomBarColor(chromeColor);
      }

      // Sync viewport dimensions
      this.syncViewportCssVariables();

      if (!this.isInitialized) {
        if (typeof tg.onEvent === 'function') {
          tg.onEvent('viewportChanged', this.boundHandleViewportChanged);
          tg.onEvent('themeChanged', this.boundHandleThemeChanged);
          tg.onEvent('activated', this.boundHandleActivated);
          tg.onEvent('deactivated', this.boundHandleDeactivated);
        }
        this.isInitialized = true;
      }
    } catch (err) {
      console.warn('[TelegramService] Initialization warning:', err);
    }
  }

  /**
   * Synchronize CSS custom properties with Telegram dynamic viewport dimensions.
   */
  public syncViewportCssVariables(): void {
    if (typeof document === 'undefined') return;

    const vh = this.getViewportHeight();
    const svh = this.getViewportStableHeight();

    const root = document.documentElement;
    root.style.setProperty('--tg-viewport-height', vh > 0 ? `${vh}px` : '100vh');
    root.style.setProperty('--tg-viewport-stable-height', svh > 0 ? `${svh}px` : '100vh');
    root.style.setProperty('--app-height', vh > 0 ? `${vh}px` : '100dvh');
  }

  private handleViewportChanged(event?: any): void {
    this.syncViewportCssVariables();
    const payload: TelegramViewportChangedPayload = {
      isStateStable: Boolean(event?.isStateStable),
    };
    for (const listener of this.viewportListeners) {
      try {
        listener(payload);
      } catch (err) {
        console.warn('[TelegramService] Viewport listener error:', err);
      }
    }
  }

  private resolveChromeThemeColor(): string {
    if (typeof document !== 'undefined') {
      const activeTheme = document.documentElement?.getAttribute?.('data-theme');
      if (activeTheme === 'editorial-paper') return '#F4F1EA';
      if (activeTheme === 'editorial-midnight') return '#141311';
      if (activeTheme === 'minimal-dark') return '#0A0A0A';
      const metaColor = document
        .querySelector?.('meta[name="theme-color"]')
        ?.getAttribute?.('content')
        ?.trim();
      if (metaColor && /^#[0-9a-f]{6}$/i.test(metaColor)) {
        return metaColor;
      }
    }
    return '#121212';
  }

  private handleThemeChanged(): void {
    const tg = this.getWebApp();
    if (tg) {
      // Preserve active app theme chrome colors when Telegram emits themeChanged
      const chromeColor = this.resolveChromeThemeColor();
      try {
        if (typeof tg.setHeaderColor === 'function') tg.setHeaderColor(chromeColor);
        if (typeof tg.setBackgroundColor === 'function') tg.setBackgroundColor(chromeColor);
        if (typeof tg.setBottomBarColor === 'function') tg.setBottomBarColor(chromeColor);
      } catch {
        // Fallback for older Telegram clients
      }
    }

    for (const listener of this.themeListeners) {
      try {
        listener();
      } catch (err) {
        console.warn('[TelegramService] Theme listener error:', err);
      }
    }
  }

  private handleActivated(): void {
    this.syncViewportCssVariables();
    for (const listener of this.activatedListeners) {
      try {
        listener();
      } catch (err) {
        console.warn('[TelegramService] Activated listener error:', err);
      }
    }
  }

  private handleDeactivated(): void {
    for (const listener of this.deactivatedListeners) {
      try {
        listener();
      } catch (err) {
        console.warn('[TelegramService] Deactivated listener error:', err);
      }
    }
  }

  /**
   * Subscribe to viewport height/stability changes.
   */
  public onViewportChanged(callback: (payload: TelegramViewportChangedPayload) => void): () => void {
    this.viewportListeners.add(callback);
    return () => {
      this.viewportListeners.delete(callback);
    };
  }

  /**
   * Subscribe to Telegram theme changes.
   */
  public onThemeChanged(callback: () => void): () => void {
    this.themeListeners.add(callback);
    return () => {
      this.themeListeners.delete(callback);
    };
  }

  /**
   * Subscribe to Telegram Mini App foreground activation events.
   */
  public onActivated(callback: () => void): () => void {
    this.activatedListeners.add(callback);
    return () => {
      this.activatedListeners.delete(callback);
    };
  }

  /**
   * Subscribe to Telegram Mini App background deactivation events.
   */
  public onDeactivated(callback: () => void): () => void {
    this.deactivatedListeners.add(callback);
    return () => {
      this.deactivatedListeners.delete(callback);
    };
  }

  /**
   * Synchronize Telegram native BackButton visibility and click handler.
   */
  public setBackButton(visible: boolean, onClick?: () => void): void {
    const tg = this.getWebApp();
    if (!tg?.BackButton) return;

    // Unregister previous click handler if set
    if (this.activeBackCallback) {
      try {
        tg.BackButton.offClick(this.activeBackCallback);
      } catch {
        // Safe ignore
      }
      this.activeBackCallback = null;
    }

    if (visible) {
      if (onClick) {
        this.activeBackCallback = onClick;
        try {
          tg.BackButton.onClick(onClick);
        } catch {
          // Safe ignore
        }
      }
      try {
        tg.BackButton.show();
      } catch {
        // Safe ignore
      }
    } else {
      try {
        tg.BackButton.hide();
      } catch {
        // Safe ignore
      }
    }
  }

  /**
   * Trigger native haptic feedback impact.
   */
  public hapticImpact(style: HapticImpactStyle = 'light'): void {
    const tg = this.getWebApp();
    if (tg?.HapticFeedback?.impactOccurred) {
      try {
        tg.HapticFeedback.impactOccurred(style);
      } catch {
        // Safe ignore in desktop/unsupported runtimes
      }
    }
  }

  /**
   * Trigger native haptic notification.
   */
  public hapticNotification(type: HapticNotificationType): void {
    const tg = this.getWebApp();
    if (tg?.HapticFeedback?.notificationOccurred) {
      try {
        tg.HapticFeedback.notificationOccurred(type);
      } catch {
        // Safe ignore
      }
    }
  }

  /**
   * Trigger native selection change haptic feedback.
   */
  public hapticSelection(): void {
    const tg = this.getWebApp();
    if (tg?.HapticFeedback?.selectionChanged) {
      try {
        tg.HapticFeedback.selectionChanged();
      } catch {
        // Safe ignore
      }
    }
  }

  /**
   * Request Telegram client to close the WebApp.
   */
  public close(): void {
    const tg = this.getWebApp();
    if (tg?.close) {
      try {
        tg.close();
      } catch {
        // Safe ignore
      }
    }
  }

  /**
   * Open an external link.
   */
  public openLink(url: string, options?: { tryInstantView?: boolean }): void {
    const tg = this.getWebApp();
    if (tg?.openLink) {
      try {
        tg.openLink(url, options ? { try_instant_view: options.tryInstantView } : undefined);
        return;
      } catch {
        // Fallback below
      }
    }
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  /**
   * Open an internal Telegram link.
   */
  public openTelegramLink(url: string): void {
    const tg = this.getWebApp();
    if (tg?.openTelegramLink) {
      try {
        tg.openTelegramLink(url);
        return;
      } catch {
        // Fallback below
      }
    }
    if (typeof window !== 'undefined') {
      window.location.href = url;
    }
  }

  /**
   * Cleanup method for testing or tear down.
   */
  public destroy(): void {
    const tg = this.getWebApp();
    if (tg && typeof tg.offEvent === 'function') {
      try {
        tg.offEvent('viewportChanged', this.boundHandleViewportChanged);
        tg.offEvent('themeChanged', this.boundHandleThemeChanged);
        tg.offEvent('activated', this.boundHandleActivated);
        tg.offEvent('deactivated', this.boundHandleDeactivated);
      } catch {
        // Safe ignore
      }
    }
    if (tg?.BackButton && this.activeBackCallback) {
      try {
        tg.BackButton.offClick(this.activeBackCallback);
      } catch {
        // Safe ignore
      }
    }
    this.activeBackCallback = null;
    this.viewportListeners.clear();
    this.themeListeners.clear();
    this.activatedListeners.clear();
    this.deactivatedListeners.clear();
    this.isInitialized = false;
  }
}

export const telegramService = new TelegramService();

/**
 * Extracts a Jam invite code from a Telegram Mini App start parameter (jam_<INVITE_CODE>).
 * Returns null if the start parameter is missing or does not have the jam_ prefix.
 */
export function parseJamStartParam(startParam: string | null | undefined): string | null {
  if (typeof startParam !== 'string') return null;
  const trimmed = startParam.trim();
  if (trimmed.startsWith('jam_')) {
    const inviteCode = trimmed.slice(4).trim();
    return inviteCode.length > 0 ? inviteCode : null;
  }
  if (trimmed.startsWith('twin_')) {
    const inviteCode = trimmed.slice(5).trim();
    return inviteCode.length > 0 ? inviteCode : null;
  }
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Extracts a canonical track UUID from a Telegram Mini App start parameter (track_<TRACK_ID>).
 */
export function parseTrackStartParam(startParam: string | null | undefined): string | null {
  if (typeof startParam !== 'string') return null;
  const trimmed = startParam.trim();
  if (!trimmed.startsWith('track_')) return null;
  const trackId = trimmed.slice(6).trim();
  return UUID_RE.test(trackId) ? trackId : null;
}

let cachedBotUsername: string | null | undefined = undefined;

export async function getPublicTelegramBotUsername(): Promise<string | null> {
  if (cachedBotUsername !== undefined) return cachedBotUsername;
  try {
    const res = await fetch('/api/auth/telegram/public-config');
    if (!res.ok) {
      cachedBotUsername = null;
      return null;
    }
    const data = await res.json();
    cachedBotUsername =
      typeof data?.botUsername === 'string' && data.botUsername.trim()
        ? data.botUsername.trim()
        : null;
    return cachedBotUsername ?? null;
  } catch {
    return null;
  }
}

export function buildTelegramTrackShareUrl(
  botUsername: string | null | undefined,
  trackId: string,
): string | null {
  if (!botUsername || !trackId) return null;
  return `https://t.me/${encodeURIComponent(botUsername)}?startapp=track_${encodeURIComponent(trackId)}`;
}

export async function shareTrackViaTelegram(params: {
  trackId: string;
  title: string;
  artist?: string;
}): Promise<{ shared: boolean; url: string | null; method: 'telegram' | 'clipboard' | 'unavailable' }> {
  const botUsername = await getPublicTelegramBotUsername();
  const url = buildTelegramTrackShareUrl(botUsername, params.trackId);
  if (!url) {
    return { shared: false, url: null, method: 'unavailable' };
  }

  const text = params.artist ? `${params.title} — ${params.artist}` : params.title;
  const tg = typeof window !== 'undefined' ? window.Telegram?.WebApp : undefined;

  if (tg && typeof tg.openTelegramLink === 'function') {
    const shareIntent = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
    try {
      tg.openTelegramLink(shareIntent);
      return { shared: true, url, method: 'telegram' };
    } catch {
      // Fall through to clipboard
    }
  }

  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(url);
      return { shared: true, url, method: 'clipboard' };
    } catch {
      // Ignored
    }
  }

  return { shared: false, url, method: 'unavailable' };
}
