/**
 * useMobileKeyboard Hook
 * Detects soft keyboard visibility on mobile browsers and Telegram Mini App WebViews
 * using visualViewport, Telegram viewport metrics, and editable element focus.
 */

import { useEffect } from 'react';
import { telegramService } from '../services/telegram.service';
import { useUiStore } from '../stores/ui.store';

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return type !== 'range' && type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit';
  }
  return tag === 'TEXTAREA' || (el as HTMLElement).isContentEditable === true;
}

export function computeKeyboardOpenState(params: {
  innerWidth: number;
  baselineHeight: number;
  visualHeight?: number;
  tgViewportHeight?: number;
  tgStableHeight?: number;
  hasFocusedInput: boolean;
}): boolean {
  const {
    innerWidth,
    baselineHeight,
    visualHeight,
    tgViewportHeight,
    tgStableHeight,
    hasFocusedInput,
  } = params;

  if (innerWidth >= 768) {
    return false;
  }

  const viewportShrunk =
    typeof visualHeight === 'number' &&
    baselineHeight > 0 &&
    baselineHeight - visualHeight > 120;

  const tgShrunk =
    typeof tgStableHeight === 'number' &&
    typeof tgViewportHeight === 'number' &&
    tgStableHeight - tgViewportHeight > 100;

  return Boolean(viewportShrunk || tgShrunk || hasFocusedInput);
}

export function useMobileKeyboard(): void {
  const setMobileKeyboardOpen = useUiStore((s) => s.setMobileKeyboardOpen);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    let baselineHeight = Math.max(
      window.innerHeight || 0,
      window.visualViewport?.height || 0,
    );
    let blurTimer: ReturnType<typeof setTimeout> | null = null;

    const evaluate = () => {
      const visualHeight = window.visualViewport?.height;
      const currentWidth = window.innerWidth;

      if (typeof visualHeight === 'number' && !isEditableElement(document.activeElement)) {
        baselineHeight = Math.max(baselineHeight, window.innerHeight || 0, visualHeight);
      }

      const tg = telegramService.getWebApp();
      const open = computeKeyboardOpenState({
        innerWidth: currentWidth,
        baselineHeight,
        visualHeight,
        tgViewportHeight: tg?.viewportHeight,
        tgStableHeight: tg?.viewportStableHeight,
        hasFocusedInput: isEditableElement(document.activeElement),
      });

      setMobileKeyboardOpen(open);
    };

    const handleFocusIn = () => {
      if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
      evaluate();
    };

    const handleFocusOut = () => {
      if (blurTimer) {
        clearTimeout(blurTimer);
      }
      // Small delay allows moving focus directly to clear button / another input cleanly
      blurTimer = setTimeout(() => {
        evaluate();
      }, 90);
    };

    const vv = window.visualViewport;
    vv?.addEventListener('resize', evaluate);
    vv?.addEventListener('scroll', evaluate);
    window.addEventListener('resize', evaluate);
    document.addEventListener('focusin', handleFocusIn);
    document.addEventListener('focusout', handleFocusOut);

    const tg = telegramService.getWebApp();
    if (tg?.onEvent) {
      try {
        tg.onEvent('viewportChanged', evaluate);
      } catch {
        // Ignore on unsupported Telegram WebApp shims
      }
    }

    evaluate();

    return () => {
      if (blurTimer) {
        clearTimeout(blurTimer);
      }
      vv?.removeEventListener('resize', evaluate);
      vv?.removeEventListener('scroll', evaluate);
      window.removeEventListener('resize', evaluate);
      document.removeEventListener('focusin', handleFocusIn);
      document.removeEventListener('focusout', handleFocusOut);
      if (tg?.offEvent) {
        try {
          tg.offEvent('viewportChanged', evaluate);
        } catch {
          // Ignore cleanup errors
        }
      }
      setMobileKeyboardOpen(false);
    };
  }, [setMobileKeyboardOpen]);
}

export const useKeyboardOpen = useMobileKeyboard;
