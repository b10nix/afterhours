import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { GlobalRole } from '../../database/entities';
import { AdminOperationsController } from '../controllers/admin-operations.controller';
import {
  OperationsTelemetryService,
  parseCgroupV2UsageUsec,
  parseCpuMaxCores,
  parseCpuSetCoreCount,
  TELEMETRY_MAX_HISTORY_SAMPLES,
  TELEMETRY_SAMPLE_INTERVAL_MS,
} from './operations-telemetry.service';

describe('OperationsTelemetryService — 5s/15m Ring Buffer, cgroup v2 CPU %, Interval ELU & Streams', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('parses Linux cpuset ranges, cgroup v2 cpu.max quotas, and cpu.stat usage_usec safely', () => {
    expect(parseCpuSetCoreCount('0')).toBe(1);
    expect(parseCpuSetCoreCount('0-3')).toBe(4);
    expect(parseCpuSetCoreCount('0-1,4,6-7')).toBe(5);
    expect(parseCpuSetCoreCount('4-2')).toBeNull();
    expect(parseCpuSetCoreCount('bad-input')).toBeNull();
    expect(parseCpuSetCoreCount('')).toBeNull();

    expect(parseCpuMaxCores('200000 100000')).toBe(2);
    expect(parseCpuMaxCores('50000 100000')).toBe(0.5);
    expect(parseCpuMaxCores('max 100000')).toBeNull();
    expect(parseCpuMaxCores('0 100000')).toBeNull();
    expect(parseCpuMaxCores('invalid')).toBeNull();

    expect(parseCgroupV2UsageUsec('usage_usec 12345678\nuser_usec 10000000\n')).toBe(12345678);
    expect(parseCgroupV2UsageUsec('no_usage_here')).toBeNull();
  });

  it('runs warm-up baseline on onModuleInit() (null utilization + reset ELD), starts exactly 1 timer, computes first 5s sample, and cleans up on onModuleDestroy()', () => {
    jest.useFakeTimers();

    const files = new Map<string, string>([
      ['/sys/fs/cgroup/memory.current', String(400 * 1024 * 1024)],
      ['/sys/fs/cgroup/memory.max', String(2048 * 1024 * 1024)],
      ['/sys/fs/cgroup/cpu.stat', 'usage_usec 10000000\n'],
      ['/sys/fs/cgroup/cpu.max', '200000 100000'], // 2 cores quota
      ['/sys/fs/cgroup/cpuset.cpus.effective', '0-3'], // 4 cores cpuset (host = 8 -> min = 2)
    ]);

    let monoNs = 1_000_000_000n;
    let wallMs = 1_700_000_000_000;
    let eluActive = 1_000;
    let eluIdle = 9_000;

    const fakeEld: any = {
      count: 0,
      min: 1_000_000,
      mean: 2_000_000,
      max: 8_000_000,
      enable: jest.fn(),
      disable: jest.fn(),
      reset: jest.fn(() => {
        fakeEld.count = 0;
      }),
      percentile: jest.fn(() => 6_500_000), // 6.5 ms
    };

    const audioService = {
      getActiveStreamsSnapshot: jest.fn(() => [
        { roomId: 'r1', isStuck: false },
        { roomId: 'r2', isStuck: true },
      ]),
      getStreamingDiagnosticsSummary: jest.fn(() => ({ activeStreams: 2 })),
    } as any;

    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    const clearIntervalSpy = jest.spyOn(globalThis, 'clearInterval');

    const svc = new OperationsTelemetryService(undefined, audioService, undefined);
    svc.configureRuntimeForTest({
      fileExists: (p) => files.has(p),
      readFileText: (p) => files.get(p) ?? '',
      getHostCpuCount: () => 8,
      getMonotonicNs: () => monoNs,
      getWallMs: () => wallMs,
      getProcessMemoryUsage: () => ({
        rss: 120_000_000,
        heapTotal: 80_000_000,
        heapUsed: 55_000_000,
        external: 2_000_000,
        arrayBuffers: 1_000_000,
      }),
      getElu: (u1, u2) => {
        if (u1 && u2) {
          const dActive = u1.active - u2.active;
          const dIdle = u1.idle - u2.idle;
          return {
            active: dActive,
            idle: dIdle,
            utilization: dActive / (dActive + dIdle),
          };
        }
        return { active: eluActive, idle: eluIdle, utilization: eluActive / (eluActive + eluIdle) };
      },
      createEventLoopMonitor: () => fakeEld,
    });

    // Duplicate onModuleInit must remain idempotent with 1 timer and 1 warm-up baseline
    svc.onModuleInit();
    svc.onModuleInit();

    expect(fakeEld.enable).toHaveBeenCalledTimes(1);
    expect(fakeEld.reset).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), TELEMETRY_SAMPLE_INTERVAL_MS);

    const warmupHistory = svc.getHistory();
    expect(warmupHistory.cpuSource).toBe('cgroup_v2');
    expect(warmupHistory.effectiveCpuCores).toBe(2);
    expect(warmupHistory.samples).toHaveLength(1);
    expect(warmupHistory.samples[0]).toMatchObject({
      cpuPercent: null,
      eventLoopUtilizationPercent: null,
      eventLoopLagP95Ms: null,
      activeStreamCount: 2,
      stuckStreamCount: 1,
    });

    // Ad-hoc getSnapshot() must NEVER reset eld or mutate ELU/CPU baselines
    const snapBefore = svc.getSnapshot();
    const snapBefore2 = svc.getSnapshot();
    expect(snapBefore.process.pid).toBe(process.pid);
    expect(snapBefore2.utilization?.cpuPercent).toBeNull();
    expect(fakeEld.reset).toHaveBeenCalledTimes(1);

    // Advance clock + counters for first completed 5-second interval:
    // 5 seconds wall time * 2 effective cores = 10,000,000 usec capacity.
    // 4,000,000 usec CPU delta => exactly 40% CPU utilization!
    monoNs += 5_000_000_000n;
    wallMs += 5_000;
    files.set('/sys/fs/cgroup/cpu.stat', 'usage_usec 14000000\n');
    eluActive += 1_250; // total delta = 5000ms, active = 1250ms => 25% interval ELU
    eluIdle += 3_750;
    fakeEld.count = 250;

    jest.advanceTimersByTime(TELEMETRY_SAMPLE_INTERVAL_MS);

    const afterTick = svc.getHistory();
    expect(afterTick.samples).toHaveLength(2);
    expect(afterTick.samples[1]).toMatchObject({
      cpuPercent: 40,
      eventLoopUtilizationPercent: 25,
      eventLoopLagP95Ms: 6.5,
      activeStreamCount: 2,
      stuckStreamCount: 1,
    });
    expect(fakeEld.reset).toHaveBeenCalledTimes(2);

    // Repeated getSnapshot() after sample reads cached interval metrics cleanly without mutating eld
    const snapAfter = svc.getSnapshot();
    expect(snapAfter.utilization).toMatchObject({
      cpuPercent: 40,
      cpuSource: 'cgroup_v2',
      effectiveCpuCores: 2,
      eventLoopUtilizationPercent: 25,
      eventLoopLagP95Ms: 6.5,
      lagWindowMs: 5000,
    });
    expect(snapAfter.eventLoop?.utilization).toBe(0.25);
    expect(snapAfter.eventLoop?.lagP95Ms).toBe(6.5);
    expect(fakeEld.reset).toHaveBeenCalledTimes(2);

    svc.onModuleDestroy();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    expect(fakeEld.disable).toHaveBeenCalledTimes(1);
    expect(svc.getSamplerStateForTest().hasTimer).toBe(false);
  });

  it('falls back honestly to process_fallback when cgroups are absent and handles counter resets safely', () => {
    let monoNs = 10_000_000_000n;
    let wallMs = 1_700_000_100_000;
    let procUser = 1_000_000;
    let procSystem = 500_000;
    let eluActive = 100;
    let eluIdle = 900;

    const svc = new OperationsTelemetryService();
    svc.configureRuntimeForTest({
      fileExists: () => false,
      getHostCpuCount: () => 4,
      getMonotonicNs: () => monoNs,
      getWallMs: () => wallMs,
      getProcessCpuUsage: () => ({ user: procUser, system: procSystem }),
      getElu: (u1, u2) => {
        if (u1 && u2) {
          const da = u1.active - u2.active;
          const di = u1.idle - u2.idle;
          return { active: da, idle: di, utilization: da / (da + di) };
        }
        return { active: eluActive, idle: eluIdle, utilization: eluActive / (eluActive + eluIdle) };
      },
      createEventLoopMonitor: () => null,
    });

    // Sample 0 (warm-up)
    const s0 = svc.collectSampleNow();
    expect(s0.cpuPercent).toBeNull();
    expect(s0.eventLoopUtilizationPercent).toBeNull();
    expect(s0.eventLoopLagP95Ms).toBeNull();

    // Sample 1 (+5s): 4 cores * 5s = 20,000,000 usec capacity; 5,000,000 usec process CPU => 25%
    monoNs += 5_000_000_000n;
    wallMs += 5_000;
    procUser += 4_000_000;
    procSystem += 1_000_000;
    eluActive += 500;
    eluIdle += 4_500;

    const s1 = svc.collectSampleNow();
    expect(s1.cpuPercent).toBe(25);
    expect(s1.eventLoopUtilizationPercent).toBe(10);
    expect(s1.eventLoopLagP95Ms).toBeNull(); // no histogram available

    const hist = svc.getHistory();
    expect(hist.cpuSource).toBe('process_fallback');
    expect(hist.effectiveCpuCores).toBe(4);
    expect(hist.scopeNote).toContain('process-only');

    // Counter reset (lower counter value) -> must return cpuPercent = null and recover next tick
    monoNs += 5_000_000_000n;
    wallMs += 5_000;
    procUser = 100_000;
    procSystem = 50_000;
    const sReset = svc.collectSampleNow();
    expect(sReset.cpuPercent).toBeNull();

    svc.onModuleDestroy();
  });

  it('records genuine zero streams accurately vs null when AudioService is unavailable or throws, and caps ring buffer at 180 samples', () => {
    // Case A: AudioService absent -> activeStreamCount & stuckStreamCount must be null (NEVER 0)
    const unavailableSvc = new OperationsTelemetryService(undefined, undefined, undefined);
    const sUnavailable = unavailableSvc.collectSampleNow(1_000_000_000n, 1_700_000_000_000);
    expect(sUnavailable.activeStreamCount).toBeNull();
    expect(sUnavailable.stuckStreamCount).toBeNull();

    // Case B: AudioService throws -> must be null (NEVER 0)
    const throwingAudio = {
      getActiveStreamsSnapshot: jest.fn(() => {
        throw new Error('registry unavailable');
      }),
      getStreamingDiagnosticsSummary: jest.fn(() => ({})),
    } as any;
    const throwingSvc = new OperationsTelemetryService(undefined, throwingAudio, undefined);
    const sThrow = throwingSvc.collectSampleNow(1_000_000_000n, 1_700_000_000_000);
    expect(sThrow.activeStreamCount).toBeNull();
    expect(sThrow.stuckStreamCount).toBeNull();

    // Case C: Zero streams + active/stuck streams + 180-sample ring buffer limit
    let mockStreams: Array<{ isStuck: boolean }> = [];
    const okAudio = {
      getActiveStreamsSnapshot: jest.fn(() => mockStreams),
      getStreamingDiagnosticsSummary: jest.fn(() => ({ activeStreams: mockStreams.length })),
    } as any;
    const okSvc = new OperationsTelemetryService(undefined, okAudio, undefined);
    let wallMs = 1_700_000_000_000;
    okSvc.configureRuntimeForTest({
      getWallMs: () => wallMs,
    });

    const sZero = okSvc.collectSampleNow(1_000_000_000n, wallMs);
    expect(sZero.activeStreamCount).toBe(0);
    expect(sZero.stuckStreamCount).toBe(0);

    mockStreams = [{ isStuck: false }, { isStuck: true }, { isStuck: true }];
    wallMs += 5_000;
    const sActive = okSvc.collectSampleNow(6_000_000_000n, wallMs);
    expect(sActive.activeStreamCount).toBe(3);
    expect(sActive.stuckStreamCount).toBe(2);

    // Push enough samples to exceed 180 cap within the 900s window
    for (let i = 0; i < 185; i += 1) {
      wallMs += 1_000;
      okSvc.collectSampleNow(BigInt((i + 10) * 1_000_000_000), wallMs);
    }
    const capped = okSvc.getHistory(900);
    expect(capped.maxSamples).toBe(TELEMETRY_MAX_HISTORY_SAMPLES);
    expect(capped.samples).toHaveLength(180);

    // Verify GET /admin/ops/telemetry/history inherits Admin RBAC guards
    const reflector = new Reflector();
    const guards = Reflect.getMetadata('__guards__', AdminOperationsController) || [];
    expect(guards).toContain(JwtAuthGuard);
    expect(guards).toContain(RolesGuard);
    const roles = reflector.getAllAndOverride<GlobalRole[]>(ROLES_KEY, [
      AdminOperationsController.prototype.getTelemetryHistory,
      AdminOperationsController,
    ]);
    expect(roles).toEqual([GlobalRole.Admin]);

    unavailableSvc.onModuleDestroy();
    throwingSvc.onModuleDestroy();
    okSvc.onModuleDestroy();
  });
});
