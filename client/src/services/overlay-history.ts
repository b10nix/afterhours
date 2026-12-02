/**
 * Overlay History Manager
 * Milestone 4.2 Spotify-Inspired UX & Aurora Glass Refinement
 *
 * Manages overlay stack (FullPlayer, Equalizer, Modals) and synchronizes with:
 * 1. Browser/Android History (`history.pushState` and `window.onpopstate`)
 * 2. Telegram WebApp native BackButton
 *
 * Ensures browser or Android back button dismisses the topmost overlay first
 * without navigating away from the current route or leaving the room.
 */

type OverlayListener = (topOverlay: string | null, stack: string[]) => void;

class OverlayHistoryManager {
  private stack: string[] = [];
  private listeners = new Set<OverlayListener>();
  private isHandlingPopstate = false;
  private isProgrammaticBack = false;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('popstate', this.handlePopstate);
    }
  }

  private handlePopstate = (_event: PopStateEvent) => {
    if (this.isProgrammaticBack) {
      this.isProgrammaticBack = false;
      return;
    }

    if (this.stack.length > 0) {
      // User pressed browser/Android back button
      this.isHandlingPopstate = true;
      this.stack.pop();
      this.notify();
      this.isHandlingPopstate = false;
    }
  };

  /**
   * Push an overlay onto the stack and record history entry
   */
  public pushOverlay(id: string) {
    if (this.stack.includes(id)) {
      // Already open; avoid duplicate history push
      return;
    }

    this.stack.push(id);
    if (typeof window !== 'undefined') {
      window.history.pushState({ afterhoursOverlay: id, depth: this.stack.length }, '');
    }
    this.notify();
  }

  /**
   * Close a specific overlay or the topmost overlay via UI action
   */
  public closeOverlay(id?: string, options?: { skipHistoryBack?: boolean }) {
    if (this.stack.length === 0) return;

    if (id) {
      const index = this.stack.indexOf(id);
      if (index === -1) return;
      this.stack.splice(index, 1);
    } else {
      this.stack.pop();
    }

    // If we're not already responding to a popstate, trigger history.back()
    // so browser history stays in sync (unless caller explicitly navigates away)
    if (!options?.skipHistoryBack && !this.isHandlingPopstate && typeof window !== 'undefined') {
      this.isProgrammaticBack = true;
      try {
        window.history.back();
      } catch {
        this.isProgrammaticBack = false;
      }
    }

    this.notify();
  }

  /**
   * Dismiss the topmost overlay (used by Telegram BackButton and Android Back)
   */
  public dismissTopOverlay(): boolean {
    if (this.stack.length === 0) return false;
    this.closeOverlay();
    return true;
  }

  /**
   * Dismiss player overlays (FullPlayer, Equalizer, Lyrics, Queue)
   * without navigating history backwards across page routes
   */
  public dismissPlayerOverlays() {
    const playerOverlays = ['equalizer', 'lyrics', 'queue', 'fullplayer'];
    const hasPlayerOverlay = this.stack.some((id) => playerOverlays.includes(id));
    if (!hasPlayerOverlay) return;

    this.stack = this.stack.filter((id) => !playerOverlays.includes(id));
    this.notify();
  }

  public getTopOverlay(): string | null {
    return this.stack.length > 0 ? this.stack[this.stack.length - 1] : null;
  }

  public hasOverlay(id: string): boolean {
    return this.stack.includes(id);
  }

  public getStack(): string[] {
    return [...this.stack];
  }

  public subscribe(listener: OverlayListener): () => void {
    this.listeners.add(listener);
    // Initial call
    listener(this.getTopOverlay(), this.getStack());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    const top = this.getTopOverlay();
    const currentStack = this.getStack();
    this.listeners.forEach((listener) => {
      try {
        listener(top, currentStack);
      } catch (err) {
        console.error('[OverlayHistoryManager] Listener error:', err);
      }
    });
  }
}

export const overlayHistory = new OverlayHistoryManager();
