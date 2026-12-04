import React from 'react';

export interface PlayerErrorBoundaryProps {
  children: React.ReactNode;
  fallbackLabel?: string;
}

interface PlayerErrorBoundaryState {
  hasError: boolean;
}

/**
 * Dedicated Error Boundary for persistent Player surfaces (MiniPlayer / FullPlayer).
 * Prevents a player UI crash from taking down the entire application shell while logging loudly.
 */
export class PlayerErrorBoundary extends React.Component<
  PlayerErrorBoundaryProps,
  PlayerErrorBoundaryState
> {
  public state: PlayerErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): PlayerErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('[PlayerErrorBoundary] Player render error:', error, info.componentStack);
  }

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}
