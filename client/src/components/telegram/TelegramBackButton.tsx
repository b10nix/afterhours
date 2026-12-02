/**
 * Telegram WebApp Native BackButton Synchronization
 * Milestone 6.1 — Telegram Mini App Integration & Mobile Runtime
 *
 * Synchronizes Telegram WebApp native BackButton with:
 * 1. Active overlays (FullPlayer, Equalizer, Modals) -> closes topmost overlay first
 * 2. Nested route navigation -> navigates back to previous screen
 * 3. Root tabs -> hides native BackButton
 */

import { useEffect, useState, FC, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { overlayHistory } from '../../services/overlay-history';
import { telegramService } from '../../services/telegram.service';

const ROOT_PATHS = ['/', '/discover', '/rooms', '/search', '/library', '/profile'];

export const TelegramBackButton: FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [hasActiveOverlay, setHasActiveOverlay] = useState(() => overlayHistory.getStack().length > 0);

  // Subscribe to overlay history changes
  useEffect(() => {
    return overlayHistory.subscribe((_top, stack) => {
      setHasActiveOverlay(stack.length > 0);
    });
  }, []);

  const handleBackClick = useCallback(() => {
    // 1. If an overlay is open, dismiss the topmost overlay first
    if (overlayHistory.dismissTopOverlay()) {
      return;
    }

    // 2. Otherwise navigate back in route history if not on a root tab
    const isRoot = ROOT_PATHS.includes(location.pathname);
    if (!isRoot) {
      navigate(-1);
    }
  }, [location.pathname, navigate]);

  useEffect(() => {
    const isRoot = ROOT_PATHS.includes(location.pathname);
    const shouldShow = hasActiveOverlay || !isRoot;

    telegramService.setBackButton(shouldShow, shouldShow ? handleBackClick : undefined);

    return () => {
      telegramService.setBackButton(false);
    };
  }, [location.pathname, hasActiveOverlay, handleBackClick]);

  return null;
};

export default TelegramBackButton;
