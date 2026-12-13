// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminEmergencySection } from './AdminEmergencySection';
import { AdminAuditLogsSection } from './AdminAuditLogsSection';
import { adminOpsApi } from '../../api/admin-ops.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setControlledValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

const flush = async (ms = 0) => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
};

describe('Admin System Sections — Emergency Controls & Audit Logs Mobile Timeline', () => {
  let container: HTMLDivElement;
  let root: Root;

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
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('renders Emergency compact rows without raw internal keys and enforces confirmation + optional audit reason', async () => {
    vi.spyOn(adminOpsApi, 'getSwitches').mockResolvedValue({
      vaultOnlyMode: { enabled: false, reason: null, updatedAt: null },
      maintenanceMode: { enabled: false, reason: null, updatedAt: null },
    });
    const setVaultOnlySpy = vi.spyOn(adminOpsApi, 'setVaultOnlyMode').mockResolvedValue({
      enabled: true,
      reason: 'Upstream 429',
      updatedAt: '2026-12-13T10:15:00Z',
    });
    const setMaintenanceSpy = vi.spyOn(adminOpsApi, 'setMaintenanceMode').mockResolvedValue({
      enabled: true,
      reason: null,
      updatedAt: '2026-12-13T10:16:00Z',
    });

    act(() => {
      root.render(<AdminEmergencySection hideSectionHeader />);
    });
    await flush(15);

    const emergencyText = byTestId('admin-emergency-section').textContent || '';
    expect(emergencyText).toContain('Vault-Only Playback');
    expect(emergencyText).toContain('Maintenance Flag');
    // Must not leak raw internal setting keys or make false HTTP 503 blocking claims
    expect(emergencyText).not.toContain('operations.vault_only_mode');
    expect(emergencyText).not.toContain('operations.maintenance_mode');
    expect(emergencyText).not.toContain('HTTP 503');
    expect(emergencyText).toContain('Administrative state flag only');

    // Click Vault-Only toggle -> opens confirmation dialog -> Cancel leaves state unchanged
    await act(async () => {
      byTestId('toggle-vault-only-btn').click();
    });
    await flush(5);
    expect(byTestId('admin-confirm-dialog')).toBeTruthy();

    await act(async () => {
      byTestId('admin-confirm-cancel').click();
    });
    await flush(5);
    expect(queryTestId('admin-confirm-dialog')).toBeNull();
    expect(setVaultOnlySpy).not.toHaveBeenCalled();
    expect(byTestId('switch-status-vault-only').textContent).toBe('Inactive');

    // Open again, fill Audit Reason inside dialog, Confirm
    await act(async () => {
      byTestId('toggle-vault-only-btn').click();
    });
    await flush(5);
    const reasonInput = byTestId<HTMLInputElement>('admin-confirm-reason-input');
    await act(async () => {
      setControlledValue(reasonInput, 'Upstream 429');
    });
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);

    expect(setVaultOnlySpy).toHaveBeenCalledWith(true, 'Upstream 429');
    expect(byTestId('switch-status-vault-only').textContent).toBe('Active');

    // Toggle Maintenance Flag and verify honest copy in dialog
    await act(async () => {
      byTestId('toggle-maintenance-btn').click();
    });
    await flush(5);
    expect(byTestId('admin-confirm-dialog').textContent).toContain(
      'does not block API traffic or terminate ongoing playback',
    );
    await act(async () => {
      byTestId('admin-confirm-submit').click();
    });
    await flush(15);
    expect(setMaintenanceSpy).toHaveBeenCalledWith(true, undefined);
  });

  it('renders Audit Logs as stacked mobile timeline with expandable redacted metadata and complete target filters', async () => {
    const getAuditLogsSpy = vi.spyOn(adminOpsApi, 'getAuditLogs').mockResolvedValue({
      items: [
        {
          id: 'log-1',
          action: 'music.sources.updated',
          targetType: 'music_source_policy',
          targetId: 'policy-abcdef123456',
          actorUserId: 'admin-1',
          actorLabel: 'admin@telegram',
          metadata: { status: 'succeeded', youtubeMode: 'fallback_only', version: 4 },
          createdAt: '2026-12-13T09:30:00Z',
        },
        {
          id: 'log-2',
          action: 'provider.arl.updated',
          targetType: 'provider_credential',
          targetId: 'deezer-arl',
          actorUserId: 'admin-1',
          actorLabel: 'admin@telegram',
          metadata: { sha256Prefix: '8f9a1b2c', redacted: true },
          createdAt: '2026-12-13T09:15:00Z',
        },
      ],
      total: 2,
      page: 1,
      limit: 25,
      totalPages: 1,
    });

    act(() => {
      root.render(<AdminAuditLogsSection hideSectionHeader />);
    });
    await flush(15);

    // No HTML <table> and no fixed min-w-[220px] class
    const section = byTestId('admin-audit-logs-section');
    expect(section.querySelector('table')).toBeNull();
    expect(byTestId('audit-action-filter').className).not.toContain('min-w-[220px]');

    // Target filters include music_source_policy and provider_credential
    const options = Array.from(
      byTestId<HTMLSelectElement>('audit-target-filter').options,
    ).map((o) => o.value);
    expect(options).toContain('music_source_policy');
    expect(options).toContain('provider_credential');

    // Card 1 shows human-readable label and status badge, expands to show raw action & metadata
    const card1 = byTestId('audit-card-log-1');
    expect(card1.textContent).toContain('Updated Music Source Policy');
    expect(byTestId('audit-status-log-1').textContent).toBe('succeeded');
    expect(queryTestId('audit-details-log-1')).toBeNull();

    await act(async () => {
      byTestId('audit-expand-log-1').click();
    });
    await flush(5);
    const details = byTestId('audit-details-log-1').textContent || '';
    expect(details).toContain('music.sources.updated');
    expect(details).toContain('fallback_only');

    // Filter triggers API call with targetType
    await act(async () => {
      const sel = byTestId<HTMLSelectElement>('audit-target-filter');
      sel.value = 'provider_credential';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush(15);
    expect(getAuditLogsSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetType: 'provider_credential' }),
    );
  });
});
