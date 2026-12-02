/**
 * Telegram WebApp Integration Hook
 * Milestone 6.1 — Telegram Mini App Integration & Mobile Runtime
 *
 * Exposes a reactive, type-safe interface to the TelegramService.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { telegramService } from '../services/telegram.service';
import {
  TelegramUser,
  TelegramPlatform,
  HapticImpactStyle,
  HapticNotificationType,
} from '../types/telegram.types';

export type { HapticImpactStyle, HapticNotificationType, TelegramUser, TelegramPlatform };

export function useTelegram() {
  const isAvailable = telegramService.isAvailable();
  const isTelegramMiniApp = telegramService.isTelegramMiniApp();
  const platform = telegramService.getPlatform();
  const version = telegramService.getVersion();
  const initData = telegramService.getInitData();
  const tg = telegramService.getWebApp();

  const [colorScheme, setColorScheme] = useState<'light' | 'dark'>(() => telegramService.getColorScheme());
  const [viewportHeight, setViewportHeight] = useState<number>(() => telegramService.getViewportHeight());
  const [viewportStableHeight, setViewportStableHeight] = useState<number>(() => telegramService.getViewportStableHeight());
  const [isExpanded, setIsExpanded] = useState<boolean>(() => telegramService.isExpanded());

  useEffect(() => {
    telegramService.initialize();

    const unsubscribeViewport = telegramService.onViewportChanged(() => {
      setViewportHeight(telegramService.getViewportHeight());
      setViewportStableHeight(telegramService.getViewportStableHeight());
      setIsExpanded(telegramService.isExpanded());
    });

    const unsubscribeTheme = telegramService.onThemeChanged(() => {
      setColorScheme(telegramService.getColorScheme());
    });

    return () => {
      unsubscribeViewport();
      unsubscribeTheme();
    };
  }, []);

  const hapticImpact = useCallback((style: HapticImpactStyle = 'light') => {
    telegramService.hapticImpact(style);
  }, []);

  const hapticNotification = useCallback((type: HapticNotificationType) => {
    telegramService.hapticNotification(type);
  }, []);

  const hapticSelection = useCallback(() => {
    telegramService.hapticSelection();
  }, []);

  const close = useCallback(() => {
    telegramService.close();
  }, []);

  const openLink = useCallback((url: string, options?: { tryInstantView?: boolean }) => {
    telegramService.openLink(url, options);
  }, []);

  const openTelegramLink = useCallback((url: string) => {
    telegramService.openTelegramLink(url);
  }, []);

  const user: TelegramUser | null = useMemo(() => {
    return telegramService.getUser();
  }, []);

  return {
    isAvailable,
    isTelegramMiniApp,
    platform,
    version,
    tg,
    user,
    initData,
    colorScheme,
    viewportHeight,
    viewportStableHeight,
    isExpanded,
    hapticImpact,
    hapticNotification,
    hapticSelection,
    close,
    openLink,
    openTelegramLink,
  };
}
