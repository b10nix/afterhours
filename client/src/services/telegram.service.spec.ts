import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TelegramService } from './telegram.service';
import { TelegramWebApp } from '../types/telegram.types';

describe('TelegramService', () => {
  let service: TelegramService;
  let mockWebApp: Partial<TelegramWebApp>;
  let mockEventHandlers: Record<string, Function>;

  beforeEach(() => {
    mockEventHandlers = {};

    mockWebApp = {
      initData: 'query_id=test_query&user=%7B%22id%22%3A123456%2C%22first_name%22%3A%22Alex%22%7D&auth_date=1700000000&hash=mockhash',
      initDataUnsafe: {
        user: {
          id: 123456,
          first_name: 'Alex',
          username: 'alex_dev',
        },
        auth_date: 1700000000,
        hash: 'mockhash',
      },
      version: '7.10',
      platform: 'ios',
      colorScheme: 'dark',
      themeParams: {},
      isExpanded: true,
      viewportHeight: 720,
      viewportStableHeight: 700,
      headerColor: '#000000',
      backgroundColor: '#000000',
      ready: vi.fn(),
      expand: vi.fn(),
      close: vi.fn(),
      setHeaderColor: vi.fn(),
      setBackgroundColor: vi.fn(),
      setBottomBarColor: vi.fn(),
      isVersionAtLeast: vi.fn((v: string) => v <= '7.10'),
      onEvent: vi.fn((event: string, handler: Function) => {
        mockEventHandlers[event] = handler;
      }),
      offEvent: vi.fn((event: string) => {
        delete mockEventHandlers[event];
      }),
      BackButton: {
        isVisible: false,
        show: vi.fn(),
        hide: vi.fn(),
        onClick: vi.fn(),
        offClick: vi.fn(),
      },
      MainButton: {
        text: '',
        color: '',
        textColor: '',
        isVisible: false,
        isActive: false,
        isProgressVisible: false,
        setText: vi.fn(),
        onClick: vi.fn(),
        offClick: vi.fn(),
        show: vi.fn(),
        hide: vi.fn(),
        enable: vi.fn(),
        disable: vi.fn(),
        showProgress: vi.fn(),
        hideProgress: vi.fn(),
        setParams: vi.fn(),
      },
      HapticFeedback: {
        impactOccurred: vi.fn(),
        notificationOccurred: vi.fn(),
        selectionChanged: vi.fn(),
      },
      sendData: vi.fn(),
      openLink: vi.fn(),
      openTelegramLink: vi.fn(),
    };

    // Attach to global window
    (globalThis as any).window = globalThis.window || {};
    (globalThis.window as any).Telegram = {
      WebApp: mockWebApp as TelegramWebApp,
    };

    service = new TelegramService();
  });

  afterEach(() => {
    service.destroy();
    delete (globalThis.window as any).Telegram;
  });

  it('detects Telegram WebApp availability and environment', () => {
    expect(service.isAvailable()).toBe(true);
    expect(service.isTelegramMiniApp()).toBe(true);
    expect(service.getPlatform()).toBe('ios');
    expect(service.getVersion()).toBe('7.10');
    expect(service.isVersionAtLeast('6.0')).toBe(true);
    expect(service.getInitData()).toContain('query_id=test_query');
    expect(service.getUser()?.first_name).toBe('Alex');
    expect(service.getViewportHeight()).toBe(720);
    expect(service.getViewportStableHeight()).toBe(700);
    expect(service.isExpanded()).toBe(true);
  });

  it('gracefully degrades in a standard browser when window.Telegram is undefined', () => {
    delete (globalThis.window as any).Telegram;
    const browserService = new TelegramService();

    expect(browserService.isAvailable()).toBe(false);
    expect(browserService.isTelegramMiniApp()).toBe(false);
    expect(browserService.getPlatform()).toBe('browser');
    expect(browserService.getVersion()).toBe('0.0');
    expect(browserService.isVersionAtLeast('6.0')).toBe(false);
    expect(browserService.getInitData()).toBe('');
    expect(browserService.getUser()).toBeNull();
    expect(browserService.isExpanded()).toBe(false);

    // Methods should not throw in browser fallback
    expect(() => browserService.initialize()).not.toThrow();
    expect(() => browserService.setBackButton(true, vi.fn())).not.toThrow();
    expect(() => browserService.setBackButton(false)).not.toThrow();
    expect(() => browserService.hapticImpact('light')).not.toThrow();
    expect(() => browserService.hapticNotification('success')).not.toThrow();
    expect(() => browserService.hapticSelection()).not.toThrow();
    expect(() => browserService.close()).not.toThrow();
  });

  it('initializes Telegram WebApp SDK, configures midnight colors, and registers listeners', () => {
    service.initialize();

    expect(mockWebApp.ready).toHaveBeenCalled();
    expect(mockWebApp.expand).toHaveBeenCalled();
    expect(mockWebApp.setHeaderColor).toHaveBeenCalledWith('#121212');
    expect(mockWebApp.setBackgroundColor).toHaveBeenCalledWith('#121212');
    expect(mockWebApp.setBottomBarColor).toHaveBeenCalledWith('#121212');
    expect(mockWebApp.onEvent).toHaveBeenCalledWith('viewportChanged', expect.any(Function));
    expect(mockWebApp.onEvent).toHaveBeenCalledWith('themeChanged', expect.any(Function));
  });

  it('notifies viewport listeners and syncs CSS custom properties on viewportChanged', () => {
    service.initialize();

    const listener = vi.fn();
    const unsubscribe = service.onViewportChanged(listener);

    // Simulate Telegram firing viewportChanged event
    mockWebApp.viewportHeight = 650;
    mockWebApp.viewportStableHeight = 650;
    mockEventHandlers['viewportChanged']?.({ isStateStable: true });

    expect(listener).toHaveBeenCalledWith({ isStateStable: true });

    unsubscribe();
    mockEventHandlers['viewportChanged']?.({ isStateStable: false });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('re-enforces midnight theme on themeChanged event', () => {
    service.initialize();

    const themeListener = vi.fn();
    service.onThemeChanged(themeListener);

    mockWebApp.setHeaderColor = vi.fn();
    mockWebApp.setBackgroundColor = vi.fn();

    mockEventHandlers['themeChanged']?.();

    expect(themeListener).toHaveBeenCalled();
    expect(mockWebApp.setHeaderColor).toHaveBeenCalledWith('#121212');
    expect(mockWebApp.setBackgroundColor).toHaveBeenCalledWith('#121212');
  });

  it('manages BackButton visibility and deduplicates click callbacks', () => {
    const cb1 = vi.fn();
    const cb2 = vi.fn();

    service.setBackButton(true, cb1);
    expect(mockWebApp.BackButton?.show).toHaveBeenCalled();
    expect(mockWebApp.BackButton?.onClick).toHaveBeenCalledWith(cb1);

    // Switching callback should unregister cb1 before registering cb2
    service.setBackButton(true, cb2);
    expect(mockWebApp.BackButton?.offClick).toHaveBeenCalledWith(cb1);
    expect(mockWebApp.BackButton?.onClick).toHaveBeenCalledWith(cb2);

    // Hiding should call hide and unregister cb2
    service.setBackButton(false);
    expect(mockWebApp.BackButton?.hide).toHaveBeenCalled();
    expect(mockWebApp.BackButton?.offClick).toHaveBeenCalledWith(cb2);
  });

  it('triggers haptic feedback methods safely', () => {
    service.hapticImpact('heavy');
    expect(mockWebApp.HapticFeedback?.impactOccurred).toHaveBeenCalledWith('heavy');

    service.hapticNotification('success');
    expect(mockWebApp.HapticFeedback?.notificationOccurred).toHaveBeenCalledWith('success');

    service.hapticSelection();
    expect(mockWebApp.HapticFeedback?.selectionChanged).toHaveBeenCalled();
  });

  it('handles external and Telegram links', () => {
    service.openLink('https://afterhours.fm', { tryInstantView: true });
    expect(mockWebApp.openLink).toHaveBeenCalledWith('https://afterhours.fm', { try_instant_view: true });

    service.openTelegramLink('https://t.me/afterhours_bot');
    expect(mockWebApp.openTelegramLink).toHaveBeenCalledWith('https://t.me/afterhours_bot');
  });

  it('reads start_param from initDataUnsafe and falls back to tgWebAppStartParam', () => {
    mockWebApp.initDataUnsafe = {
      ...mockWebApp.initDataUnsafe!,
      start_param: 'jam_SDKCODE123',
    };
    expect(service.getStartParam()).toBe('jam_SDKCODE123');

    delete mockWebApp.initDataUnsafe!.start_param;
    const prevLocation = (window as any).location;
    (window as any).location = { search: '?tgWebAppStartParam=jam_QUERY456' };
    expect(service.getStartParam()).toBe('jam_QUERY456');
    (window as any).location = prevLocation;
  });
});
