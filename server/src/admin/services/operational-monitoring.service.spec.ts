import { OperationalMonitoringService } from './operational-monitoring.service';

class TestableMonitoringService extends OperationalMonitoringService {
  public sentMessages: string[] = [];

  protected override async sendTelegramMessage(text: string): Promise<void> {
    this.sentMessages.push(text);
  }
}

describe('OperationalMonitoringService (M7.7)', () => {
  it('keeps Telegram alerts disabled by default, deduplicates active incidents, and sends recovery notifications when enabled', async () => {
    const cfgMock: any = {
      get: jest.fn((k: string) => {
        if (k === 'TELEGRAM_BOT_TOKEN') return '12345:TEST_TOKEN';
        if (k === 'TELEGRAM_ALERT_CHAT_ID') return '-10012345';
        return undefined;
      }),
    };

    const svc = new TestableMonitoringService(
      undefined,
      undefined,
      undefined,
      undefined,
      cfgMock,
    );

    const unhealthyOverview: any = {
      collectedAt: new Date().toISOString(),
      database: { status: 'disconnected' },
      redis: { connected: false, mode: 'in_memory_fallback' },
      storage: { dataRoot: { accessible: true, freeGb: 100 } },
      hotCache: { ready: 0, failed: 0, downloading: 0, totalBytes: 0 },
      migrations: { queued: 0, running: 0, failed: 0, completed: 0 },
      ffmpeg: { activeStreams: 0, stuckStreams: 0 },
      backups: null,
      alerts: { config: svc.getAlertConfig(), activeIncidents: [] },
    };

    // Disabled by default -> records incident but does NOT dispatch Telegram messages
    const disabledRes = await svc.evaluateAlerts(unhealthyOverview);
    expect(disabledRes.skippedReason).toBe('alerts_disabled');
    expect(disabledRes.activeIncidents).toHaveLength(1);
    expect(svc.sentMessages).toHaveLength(0);

    // Enable alerts -> dispatches once, deduplicates second run within cooldown
    await svc.updateAlertConfig({ enabled: true, cooldownSec: 900 });
    const res1 = await svc.evaluateAlerts(unhealthyOverview);
    expect(res1.dispatchedCount).toBe(1);
    expect(svc.sentMessages[0]).toContain('[CRITICAL] db_disconnected');

    const res2 = await svc.evaluateAlerts(unhealthyOverview);
    expect(res2.dispatchedCount).toBe(0);

    // Recover -> sends single recovery notification
    const healthyOverview: any = {
      ...unhealthyOverview,
      database: { status: 'connected' },
    };
    const res3 = await svc.evaluateAlerts(healthyOverview);
    expect(res3.resolvedCount).toBe(1);
    expect(res3.dispatchedCount).toBe(1);
    expect(svc.sentMessages[1]).toContain('[RESOLVED] db_disconnected');
  });
});
