import { ConfigService } from '@nestjs/config';
import { PotProviderHealthService } from './pot-provider-health.service';

describe('PotProviderHealthService', () => {
  let service: PotProviderHealthService;
  let configService: ConfigService;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.poTokenEnabled') return true;
        if (key === 'youtube.potProviderUrl') return 'http://localhost:4416';
        return def;
      }),
    } as unknown as ConfigService;

    service = new PotProviderHealthService(configService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('should return health status when provider responds 200 OK', async () => {
    const mockData = { server_uptime: 42.5, version: '2.0.2' };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => mockData,
    });

    const status = await service.getStatus();
    expect(status.isHealthy).toBe(true);
    expect(status.version).toBe('2.0.2');
    expect(status.serverUptime).toBe(42.5);
  });

  it('should handle downtime gracefully without throwing', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('Connection refused'));

    const status = await service.getStatus();
    expect(status.isHealthy).toBe(false);
    expect(status.error).toContain('Connection refused');
  });

  it('should return disabled status if poToken is not enabled', async () => {
    const disabledConfig = {
      get: jest.fn((key: string, def?: any) => {
        if (key === 'youtube.poTokenEnabled') return false;
        return def;
      }),
    } as unknown as ConfigService;

    const disabledService = new PotProviderHealthService(disabledConfig);
    const status = await disabledService.getStatus();
    expect(status.isEnabled).toBe(false);
    expect(status.isHealthy).toBe(false);
  });
});
