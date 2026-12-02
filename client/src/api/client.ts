/**
 * Core HTTP Fetch API Client
 * Coordinator Owned & Frozen (Pre-Delegation)
 */

import { ApiErrorResponse } from '../types/api.types';

export class ApiError extends Error {
  public readonly statusCode: number;
  public readonly details?: string | string[];

  constructor(statusCode: number, message: string, details?: string | string[]) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

class ApiClient {
  private token: string | null = null;
  private adminCsrfToken: string | null = null;
  private onUnauthorizedCallback: (() => void) | null = null;

  public setToken(token: string | null): void {
    this.token = token;
  }

  public getToken(): string | null {
    return this.token;
  }

  public setAdminCsrfToken(token: string | null): void {
    this.adminCsrfToken = token;
  }

  public onUnauthorized(callback: () => void): void {
    this.onUnauthorizedCallback = callback;
  }

  public async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const url = endpoint.startsWith('http') ? endpoint : `/api${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

    const headers = new Headers(options.headers);
    if (options.body !== undefined && !headers.has('Content-Type') && !(options.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }

    if (this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }

    const method = (options.method || 'GET').toUpperCase();
    const isAdminEndpoint = endpoint.startsWith('/admin') || endpoint.startsWith('admin');
    if (
      isAdminEndpoint &&
      method !== 'GET' &&
      method !== 'HEAD' &&
      method !== 'OPTIONS'
    ) {
      const cookieVal =
        typeof document !== 'undefined'
          ? document.cookie
              .split(';')
              .map((c) => c.trim())
              .find((c) => c.startsWith('ah_admin_csrf='))
              ?.slice('ah_admin_csrf='.length)
          : undefined;
      const csrfVal = cookieVal
        ? decodeURIComponent(cookieVal)
        : this.adminCsrfToken;
      if (csrfVal && !headers.has('X-Admin-CSRF')) {
        headers.set('X-Admin-CSRF', csrfVal);
      }
    }

    const response = await fetch(url, {
      ...options,
      headers,
      credentials: 'include', // Always send and receive HTTP-only session cookie (sat)
    });

    if (response.status === 401) {
      if (this.onUnauthorizedCallback) {
        this.onUnauthorizedCallback();
      }
    }

    if (!response.ok) {
      let errorBody: ApiErrorResponse | null = null;
      let errorMessage = `HTTP ${response.status} ${response.statusText}`;

      try {
        errorBody = (await response.json()) as ApiErrorResponse;
        if (errorBody && errorBody.message) {
          errorMessage = Array.isArray(errorBody.message)
            ? errorBody.message.join(', ')
            : errorBody.message;
        }
      } catch {
        // Response was not JSON, fallback to status text
      }

      throw new ApiError(response.status, errorMessage, errorBody?.message);
    }

    if (response.status === 204) {
      return undefined as unknown as T;
    }

    return (await response.json()) as T;
  }

  public get<T>(endpoint: string, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, { ...options, method: 'GET' });
  }

  public post<T>(endpoint: string, body?: unknown, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: 'POST',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  public put<T>(endpoint: string, body?: unknown, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: 'PUT',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  public patch<T>(endpoint: string, body?: unknown, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, {
      ...options,
      method: 'PATCH',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  public delete<T>(endpoint: string, options?: RequestInit): Promise<T> {
    return this.request<T>(endpoint, { ...options, method: 'DELETE' });
  }
}

export const apiClient = new ApiClient();
