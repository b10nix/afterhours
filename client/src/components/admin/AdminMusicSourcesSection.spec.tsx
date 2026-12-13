// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminMusicSourcesSection } from './AdminMusicSourcesSection';
import { adminMusicSourcesApi } from '../../api/admin-music-sources.api';
import { adminOpsApi } from '../../api/admin-ops.api';
import { useUiStore } from '../../stores/ui.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setControlledValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

const flush = async (ms = 0) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

describe('AdminMusicSourcesSection — Unified Sources Page & Secret Hygiene', () => {
  let container: HTMLDivElement;
  let root: Root;
  let storageSetSpy: ReturnType<typeof vi.spyOn>;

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

    storageSetSpy = vi.spyOn(Storage.prototype, 'setItem');
    useUiStore.setState({ toast: null });

    vi.spyOn(adminMusicSourcesApi, 'getOverview').mockResolvedValue({
      policy: {
        vaultEnabled: true,
        deezerEnabled: true,
        soundcloudEnabled: true,
        youtubeMode: 'on',
      },
      version: 5,
      updatedAt: '2026-12-13T10:00:00Z',
      sources: [
        {
          id: 'vault',
          name: 'Telegram Vault',
          enabled: true,
          mode: 'on',
          supportsSearch: true,
          supportsPlayback: true,
          credentialRequired: false,
          credentialConfigured: true,
          credentialStatus: 'connected',
        },
        {
          id: 'deezer',
          name: 'Deezer',
          enabled: true,
          mode: 'on',
          supportsSearch: true,
          supportsPlayback: true,
          credentialRequired: false,
          credentialConfigured: true,
          credentialStatus: 'configured',
          credentialSha256Prefix: 'aa11bb22',
          credentialUpdatedAt: '2026-12-13T08:00:00Z',
          lastVerification: null,
        },
        {
          id: 'soundcloud',
          name: 'SoundCloud',
          enabled: true,
          mode: 'on',
          supportsSearch: true,
          supportsPlayback: true,
          credentialRequired: false,
          credentialConfigured: true,
          credentialStatus: 'healthy',
          credentialSource: 'admin_managed',
          hasBackup: true,
        },
        {
          id: 'youtube',
          name: 'YouTube',
          enabled: true,
          mode: 'on',
          supportsSearch: true,
          supportsPlayback: true,
          credentialRequired: false,
          credentialConfigured: true,
          credentialStatus: 'healthy',
          credentialSource: 'admin_managed',
          hasBackup: true,
          potHealthy: true,
        },
      ],
    });

    vi.spyOn(adminOpsApi, 'getCookies').mockResolvedValue({
      checkedAt: '2026-12-13T10:00:00Z',
      providers: [
        {
          provider: 'soundcloud',
          status: 'healthy',
          source: 'admin_managed',
          isConfigured: true,
          hasBackup: true,
          validCookieLines: 14,
          expiresAt: '2027-01-01T00:00:00Z',
          updatedAt: '2026-12-13T07:00:00Z',
          sha256Prefix: 'sc123456',
          lastHealthCheckAt: '2026-12-13T09:00:00Z',
          lastErrorCategory: 'none',
          lastErrorMessage: null,
        },
        {
          provider: 'youtube',
          status: 'healthy',
          source: 'admin_managed',
          isConfigured: true,
          hasBackup: true,
          validCookieLines: 22,
          expiresAt: '2027-02-01T00:00:00Z',
          updatedAt: '2026-12-13T07:00:00Z',
          sha256Prefix: 'yt987654',
          lastHealthCheckAt: '2026-12-13T09:00:00Z',
          lastErrorCategory: 'none',
          lastErrorMessage: null,
        },
      ],
    });

    vi.spyOn(adminOpsApi, 'getPotHealth').mockResolvedValue({
      isEnabled: true,
      isHealthy: true,
      providerUrl: 'http://bgutil-pot:4416',
      version: '1.2.9',
      lastCheckedAt: Date.now(),
      latencyMs: 24,
      errorCategory: null,
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders unified One Provider = One Card layout with Vault policy strip and bgutil-pot health', async () => {
    act(() => {
      root.render(<AdminMusicSourcesSection hideSectionHeader />);
    });
    await flush(15);

    expect(byTestId('source-policy-vault-strip')).toBeTruthy();
    expect(byTestId('source-card-deezer')).toBeTruthy();
    expect(byTestId('source-card-soundcloud')).toBeTruthy();
    expect(byTestId('source-card-youtube')).toBeTruthy();

    const potText = byTestId('pot-health-summary').textContent || '';
    expect(potText).toContain('1.2.9');
    expect(potText).toContain('24 ms');
    expect(potText).toContain('Healthy');
  });

  it('handles Deezer ARL add/replace/verify/delete and clears draft secrets on submit & cancel without persisting', async () => {
    const saveArlSpy = vi.spyOn(adminMusicSourcesApi, 'saveDeezerArl').mockResolvedValue({
      configured: true,
      syntacticallyValid: true,
      sha256Prefix: 'newdig99',
      updatedAt: '2026-12-13T10:10:00Z',
      credentialState: 'configured',
    });
    const verifySpy = vi.spyOn(adminMusicSourcesApi, 'verifyDeezer').mockResolvedValue({
      provider: 'deezer',
      credentialPresent: true,
      syntacticallyValid: true,
      authVerified: true,
      providerReachable: true,
      searchFunctional: true,
      playbackFunctional: true,
      status: 'healthy',
      checkedAt: '2026-12-13T10:11:00Z',
      latencyMs: 118,
      errorCategory: 'none',
      details: 'Deezer ARL auth and public search healthy.',
    });
    const deleteArlSpy = vi.spyOn(adminMusicSourcesApi, 'deleteDeezerArl').mockResolvedValue({
      configured: false,
      syntacticallyValid: false,
      sha256Prefix: null,
      updatedAt: null,
      credentialState: 'not_configured',
    });

    act(() => {
      root.render(<AdminMusicSourcesSection hideSectionHeader />);
    });
    await flush(15);

    // Open ARL editor, type secret, then Cancel -> secret cleared on re-open
    const secretArl = 'super_secret_deezer_arl_value_999999';
    await act(async () => {
      byTestId('deezer-arl-edit-btn').click();
    });
    await act(async () => {
      setControlledValue(byTestId<HTMLInputElement>('deezer-arl-input'), secretArl);
    });
    expect(byTestId<HTMLInputElement>('deezer-arl-input').value).toBe(secretArl);

    await act(async () => {
      byTestId('deezer-arl-cancel-btn').click();
    });
    await act(async () => {
      byTestId('deezer-arl-edit-btn').click();
    });
    expect(byTestId<HTMLInputElement>('deezer-arl-input').value).toBe('');

    // Submit secret -> saveDeezerArl called, input cleared & closed, zero secret in DOM/storage/toasts
    await act(async () => {
      setControlledValue(byTestId<HTMLInputElement>('deezer-arl-input'), secretArl);
    });
    await act(async () => {
      byTestId('deezer-arl-save-btn').click();
    });
    await flush(15);
    expect(saveArlSpy).toHaveBeenCalledWith(secretArl);
    expect(queryTestId('deezer-arl-input')).toBeNull();
    expect(storageSetSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain(secretArl);
    expect(JSON.stringify(useUiStore.getState().toast)).not.toContain(secretArl);

    // Verify Deezer -> shows latency & status
    await act(async () => {
      byTestId('deezer-verify-btn').click();
    });
    await flush(15);
    expect(verifySpy).toHaveBeenCalled();
    expect(byTestId('deezer-verify-result').textContent).toContain('118ms');

    // Delete ARL requires confirmation
    await act(async () => {
      byTestId('deezer-arl-delete-btn').click();
    });
    expect(byTestId('admin-confirm-dialog')).toBeTruthy();
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(deleteArlSpy).toHaveBeenCalled();
  });

  it('supports SoundCloud and YouTube cookie upload/verify/rollback/delete/details without exposing secret values', async () => {
    const uploadSpy = vi.spyOn(adminOpsApi, 'uploadCookie').mockResolvedValue({} as any);
    const verifyCookieSpy = vi.spyOn(adminOpsApi, 'verifyProviderHealth').mockResolvedValue({
      provider: 'soundcloud',
      healthy: true,
      status: 'healthy',
      errorCategory: 'none',
      latencyMs: 95,
      checkedAt: '2026-12-13T10:12:00Z',
      details: 'Authenticated stream probe ok',
    });
    const rollbackSpy = vi.spyOn(adminOpsApi, 'rollbackCookie').mockResolvedValue({} as any);
    const deleteSpy = vi.spyOn(adminOpsApi, 'deleteCookie').mockResolvedValue({} as any);
    const detailsSpy = vi.spyOn(adminOpsApi, 'getCookieDetails').mockResolvedValue({
      provider: 'youtube',
      configured: true,
      source: 'admin_managed',
      status: 'healthy',
      format: 'netscape',
      parseStatus: 'valid',
      parseError: null,
      fileSizeBytes: 1280,
      totalLines: 22,
      parsedCookieCount: 1,
      uniqueDomainCount: 1,
      sha256Prefix: 'yt987654',
      lastModifiedAt: '2026-12-13T07:00:00Z',
      readOnlyMount: false,
      lastHealthCheckAt: '2026-12-13T09:00:00Z',
      lastVerificationResult: null,
      verificationStages: {
        fileExists: true,
        formatValid: true,
        notExpired: true,
        authVerified: true,
        searchWorks: true,
        playbackWorks: true,
      },
      cookies: [
        {
          domain: '.youtube.com',
          name: 'SAPISID',
          expiresAt: '2027-02-01T00:00:00Z',
          persistence: 'persistent',
          secure: true,
          httpOnly: true,
          sameSite: 'Lax',
          status: 'valid',
        },
      ],
    });

    act(() => {
      root.render(<AdminMusicSourcesSection hideSectionHeader />);
    });
    await flush(15);

    const rawCookieSecret = '# Netscape HTTP Cookie File\n.soundcloud.com\tTRUE\t/\tTRUE\t1900000000\toauth_token\tSECRET_SC_TOKEN_XYZ';
    await act(async () => {
      byTestId('sources-cookie-upload-soundcloud').click();
    });
    await act(async () => {
      setControlledValue(byTestId<HTMLTextAreaElement>('sources-cookie-textarea-soundcloud'), rawCookieSecret);
    });
    await act(async () => {
      byTestId('sources-cookie-cancel-soundcloud').click();
    });
    await act(async () => {
      byTestId('sources-cookie-upload-soundcloud').click();
    });
    expect(byTestId<HTMLTextAreaElement>('sources-cookie-textarea-soundcloud').value).toBe('');

    // Submit SoundCloud cookie
    await act(async () => {
      setControlledValue(byTestId<HTMLTextAreaElement>('sources-cookie-textarea-soundcloud'), rawCookieSecret);
    });
    await act(async () => {
      byTestId('sources-cookie-submit-soundcloud').click();
    });
    await flush(15);
    expect(uploadSpy).toHaveBeenCalledWith('soundcloud', rawCookieSecret);
    expect(document.body.textContent).not.toContain('SECRET_SC_TOKEN_XYZ');

    // Verify, Rollback, Delete SoundCloud cookies
    await act(async () => {
      byTestId('sources-cookie-verify-soundcloud').click();
    });
    await flush(15);
    expect(verifyCookieSpy).toHaveBeenCalledWith('soundcloud');

    await act(async () => {
      byTestId('sources-cookie-rollback-soundcloud').click();
    });
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(rollbackSpy).toHaveBeenCalledWith('soundcloud');

    await act(async () => {
      byTestId('sources-cookie-delete-youtube').click();
    });
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(deleteSpy).toHaveBeenCalledWith('youtube');

    // Expand YouTube sanitized cookie details
    await act(async () => {
      byTestId('cookie-details-toggle-youtube').click();
    });
    await flush(15);
    expect(detailsSpy).toHaveBeenCalledWith('youtube');
    const panelText = byTestId('cookie-details-panel-youtube').textContent || '';
    expect(panelText).toContain('.youtube.com');
    expect(panelText).toContain('SAPISID');
    expect(panelText).toContain('Auth Verified: Pass');
  });

  it('sends expectedVersion on Vault/YouTube policy updates and reloads without overwriting on 409 Conflict', async () => {
    const updatePolicySpy = vi
      .spyOn(adminMusicSourcesApi, 'updatePolicy')
      .mockRejectedValueOnce(Object.assign(new Error('Version conflict (409)'), { statusCode: 409 }))
      .mockResolvedValueOnce({
        policy: {
          vaultEnabled: false,
          deezerEnabled: true,
          soundcloudEnabled: true,
          youtubeMode: 'fallback_only',
        },
        version: 6,
        updatedAt: '2026-12-13T10:20:00Z',
      });

    const getOverviewSpy = vi.mocked(adminMusicSourcesApi.getOverview);

    act(() => {
      root.render(<AdminMusicSourcesSection hideSectionHeader />);
    });
    await flush(15);
    const initialCalls = getOverviewSpy.mock.calls.length;

    // Toggle Vault & set YouTube mode to fallback_only
    await act(async () => {
      byTestId('toggle-source-vault').click();
      byTestId('youtube-mode-fallback_only').click();
    });
    expect(byTestId('sources-policy-dirty-bar')).toBeTruthy();

    await act(async () => {
      byTestId('save-sources-policy-btn').click();
    });
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(20);

    expect(updatePolicySpy).toHaveBeenCalledWith({
      vaultEnabled: false,
      deezerEnabled: true,
      soundcloudEnabled: true,
      youtubeMode: 'fallback_only',
      expectedVersion: 5,
    });
    // 409 Conflict shows notice and reloads latest overview from server
    expect(byTestId('sources-conflict-notice')).toBeTruthy();
    expect(getOverviewSpy.mock.calls.length).toBeGreaterThan(initialCalls);

    // Retry policy update succeeds cleanly with updated draft
    await act(async () => {
      byTestId('toggle-source-vault').click();
    });
    await act(async () => {
      byTestId('save-sources-policy-btn').click();
    });
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(updatePolicySpy).toHaveBeenCalledTimes(2);
  });

  it('does not fabricate Healthy status when provider health is unknown/unverified and hides credential controls on Vault', async () => {
    vi.spyOn(adminMusicSourcesApi, 'getOverview').mockResolvedValue({
      policy: { vaultEnabled: true, deezerEnabled: true, soundcloudEnabled: false, youtubeMode: 'off' },
      version: 1,
      updatedAt: '2026-12-13T10:00:00Z',
      sources: [
        {
          id: 'vault',
          name: 'Telegram Vault',
          enabled: true,
          mode: 'on',
          supportsSearch: true,
          supportsPlayback: true,
          credentialRequired: false,
          credentialConfigured: true,
          credentialStatus: 'connected',
        },
        {
          id: 'deezer',
          name: 'Deezer',
          enabled: true,
          mode: 'on',
          supportsSearch: true,
          supportsPlayback: true,
          credentialRequired: false,
          credentialConfigured: false,
          credentialStatus: 'not_configured',
          lastVerification: null,
        },
      ],
    });
    vi.spyOn(adminOpsApi, 'getCookies').mockResolvedValue({
      checkedAt: '2026-12-13T10:00:00Z',
      providers: [
        {
          provider: 'soundcloud',
          status: 'unknown',
          source: 'none',
          isConfigured: false,
          hasBackup: false,
        } as any,
      ],
    });

    act(() => {
      root.render(<AdminMusicSourcesSection hideSectionHeader />);
    });
    await flush(15);

    expect(byTestId('source-policy-vault-strip').textContent).not.toContain('ARL');
    expect(byTestId('source-policy-vault-strip').textContent).not.toContain('Cookies');
    expect(byTestId('source-card-deezer').textContent).toContain('Not Checked');
    expect(byTestId('source-card-deezer').textContent).not.toContain('Public CatalogHealthy');
    expect(byTestId('source-card-soundcloud').textContent).toContain('Unknown');
    expect(byTestId('source-card-soundcloud').textContent).not.toContain('Healthy');
  });
});
