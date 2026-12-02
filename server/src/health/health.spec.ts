import { HealthService } from './health.service';
import { HealthController } from './health.controller';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { HttpStatus } from '@nestjs/common';
import { FastifyReply } from 'fastify';

describe('Health Module', () => {
  let healthService: HealthService;
  let healthController: HealthController;
  let mockConfigService: Partial<ConfigService>;
  let mockDataSource: Partial<DataSource>;

  beforeEach(() => {
    mockConfigService = {
      get: jest.fn((key: string, defaultValue?: any) => {
        if (key === 'env') return 'test';
        if (key === 'storage.dataDir') return './test-data';
        if (key === 'storage.cacheDir') return './test-data/hot-cache';
        if (key === 'storage.flacDir') return './test-data/flac';
        return defaultValue;
      }),
    };

    mockDataSource = {
      isInitialized: true,
      query: jest.fn().mockResolvedValue([{ '?column?': 1 }]),
    };

    healthService = new HealthService(
      mockConfigService as ConfigService,
      mockDataSource as DataSource,
    );

    healthController = new HealthController(healthService);
  });

  describe('HealthService', () => {
    it('should return liveness status ok without requiring database', async () => {
      const liveness = await healthService.checkLiveness();

      expect(liveness.status).toBe('ok');
      expect(typeof liveness.uptime_seconds).toBe('number');
      expect(typeof liveness.timestamp).toBe('string');
    });

    it('should report database connected with latency when query succeeds', async () => {
      const dbCheck = await healthService.checkDatabase();

      expect(dbCheck.status).toBe('connected');
      expect(typeof dbCheck.latency_ms).toBe('number');
      expect(mockDataSource.query).toHaveBeenCalledWith('SELECT 1');
    });

    it('should report database disconnected when uninitialized or query fails', async () => {
      (mockDataSource.query as jest.Mock).mockRejectedValueOnce(new Error('Connection lost'));

      const dbCheck = await healthService.checkDatabase();
      expect(dbCheck.status).toBe('disconnected');
      expect(dbCheck.latency_ms).toBeUndefined();
    });

    it('should report readiness as true when db and storage are healthy', async () => {
      jest.spyOn(healthService, 'checkStorage').mockResolvedValueOnce({
        dataRoot: { accessible: true },
        cacheDir: { accessible: true },
        flacDir: { accessible: true },
      });

      const readiness = await healthService.checkReadiness();
      expect(readiness.isReady).toBe(true);
      expect((readiness.details.database as any).status).toBe('connected');
    });

    it('should report readiness as false when db is disconnected', async () => {
      (mockDataSource.query as jest.Mock).mockRejectedValueOnce(new Error('Connection lost'));

      const readiness = await healthService.checkReadiness();
      expect(readiness.isReady).toBe(false);
      expect((readiness.details.database as any).status).toBe('disconnected');
    });

    it('should return error status in getFullHealth when db is disconnected', async () => {
      (mockDataSource.query as jest.Mock).mockRejectedValueOnce(new Error('DB failure'));

      const health = await healthService.getFullHealth();
      expect(health.status).toBe('error');
      expect(health.checks.database.status).toBe('disconnected');
      expect(health.version).toBe('2.0.0');
    });
  });

  describe('HealthController', () => {
    let mockReply: Partial<FastifyReply>;
    let statusSpy: jest.Mock;
    let sendSpy: jest.Mock;

    beforeEach(() => {
      sendSpy = jest.fn();
      statusSpy = jest.fn().mockReturnValue({ send: sendSpy });
      mockReply = {
        status: statusSpy,
        send: sendSpy,
      };
    });

    it('should return 200 OK for liveness endpoint', async () => {
      await healthController.getLiveness(mockReply as FastifyReply);

      expect(statusSpy).toHaveBeenCalledWith(HttpStatus.OK);
      expect(sendSpy).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'ok' }),
      );
    });

    it('should return 200 OK for readiness when service is ready', async () => {
      jest.spyOn(healthService, 'checkReadiness').mockResolvedValueOnce({
        isReady: true,
        details: {},
      });

      await healthController.getReadiness(mockReply as FastifyReply);

      expect(statusSpy).toHaveBeenCalledWith(HttpStatus.OK);
    });

    it('should return 503 SERVICE_UNAVAILABLE for readiness when service is not ready', async () => {
      jest.spyOn(healthService, 'checkReadiness').mockResolvedValueOnce({
        isReady: false,
        details: {},
      });

      await healthController.getReadiness(mockReply as FastifyReply);

      expect(statusSpy).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    });

    it('should return 503 when full health status is error', async () => {
      jest.spyOn(healthService, 'getFullHealth').mockResolvedValueOnce({
        status: 'error',
        version: '2.0.0',
        environment: 'test',
        uptime_seconds: 10,
        timestamp: new Date().toISOString(),
        checks: {
          database: { status: 'disconnected' },
          storage: {
            dataRoot: { accessible: true },
            cacheDir: { accessible: true },
            flacDir: { accessible: true },
          },
        },
      });

      await healthController.getHealth(mockReply as FastifyReply);

      expect(statusSpy).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    });
  });
});
