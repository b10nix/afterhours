import { ConfigService } from '@nestjs/config';
import { RedisCacheService } from './redis-cache.service';

describe('RedisCacheService', () => {
  let service: RedisCacheService;
  let configService: ConfigService;

  beforeEach(() => {
    configService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'redis.enabled') return false; // In-memory mode for unit tests
        if (key === 'redis.url') return 'redis://localhost:6379';
        return defaultValue;
      }),
    } as unknown as ConfigService;

    service = new RedisCacheService(configService);
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('should operate in in-memory mode when Redis is disabled', () => {
    expect(service.isUsingRedis()).toBe(false);
  });

  it('should store, retrieve, and delete items in cache', async () => {
    const key = 'test:key';
    const data = { id: '123', title: 'Test Song' };

    await service.set(key, data, 10);
    const cached = await service.get<typeof data>(key);
    expect(cached).toEqual(data);

    await service.del(key);
    const afterDel = await service.get(key);
    expect(afterDel).toBeNull();
  });

  it('should return null for expired cache items', async () => {
    const key = 'test:expired';
    const data = { hello: 'world' };

    // Set TTL of 1 second
    await service.set(key, data, 1);

    // Mock Date.now to 2 seconds later
    const realNow = Date.now;
    try {
      Date.now = jest.fn(() => realNow() + 2000);
      const cached = await service.get(key);
      expect(cached).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });

  it('should generate standardized keys', () => {
    expect(RedisCacheService.getSearchKey('youtube', '  Chill Beats  ', 20)).toBe(
      'youtube:search:chill beats:20',
    );
    expect(RedisCacheService.getMetadataKey('youtube', 'dQw4w9WgXcQ')).toBe(
      'youtube:meta:dQw4w9WgXcQ',
    );
    expect(RedisCacheService.getStreamKey('youtube', 'dQw4w9WgXcQ')).toBe(
      'youtube:stream:dQw4w9WgXcQ',
    );
  });
});
