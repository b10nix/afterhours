import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { EventEmitter } from 'events';
import { AudioService } from './audio.service';
import { VpsSettingsService } from '../vps-settings/vps-settings.service';
import { PlaybackPerformanceMetricsService } from '../storage/playback-performance-metrics.service';
import { WsBroadcasterService } from '../rooms/gateway/ws-broadcaster.service';
import { OperationsTelemetryService } from '../admin/services/operations-telemetry.service';
import { RoomsController } from '../rooms/controllers/rooms.controller';
import { WsCloseCode } from '../rooms/gateway/ws-types';
import { WebSocket } from 'ws';
import type { User } from '../database/entities';

function createMockVpsSettings() {
  return {
    getActiveConfig: jest.fn().mockReturnValue({
      streaming: {
        max_active_room_encoders: 5,
        room_audio_bitrate: 128,
      },
    }),
  } as unknown as VpsSettingsService;
}

describe('M8.3.2 Server Streaming, Diagnostics, Grace Reaper & HTTP 206 Suite', () => {
  describe('AudioService Real FFmpeg Pipeline, Capabilities & Conditional -c:a copy', () => {
    let tmpDir: string;
    let m4aFile: string;
    let mp3File: string;
    let ffmpegAvailable = false;

    beforeAll(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-m832-audio-'));
      m4aFile = path.join(tmpDir, 'fixture-48k-stereo.m4a');
      mp3File = path.join(tmpDir, 'fixture.mp3');
      try {
        execFileSync('ffmpeg', [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=1.2',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-c:a',
          'aac',
          '-b:a',
          '128k',
          m4aFile,
        ]);
        fs.writeFileSync(mp3File, Buffer.from('placeholder'));
        ffmpegAvailable = true;
      } catch {
        ffmpegAvailable = false;
      }
    });

    afterAll(() => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    });

    it('probes FFmpeg -readrate_initial_burst capability and places -re & -readrate_initial_burst before -i', async () => {
      const svc = new AudioService(createMockVpsSettings());
      try {
        const supported = await svc.probeFfmpegCapabilities();
        if (ffmpegAvailable) {
          expect(typeof supported).toBe('boolean');
        }
        const args = svc.buildFfmpegArgs(
          { sourceType: 'file', uri: m4aFile },
          128,
          { enableInitialBurst: true },
        );
        expect(args).toContain('-re');
        expect(args).toContain('-readrate_initial_burst');
        expect(args.indexOf('-re')).toBeLessThan(args.indexOf('-i'));
        expect(args.indexOf('-readrate_initial_burst')).toBeLessThan(args.indexOf('-i'));
      } finally {
        svc.onModuleDestroy();
      }
    });

    it('restricts -c:a copy strictly to verified 48kHz stereo AAC M4A/MP4 local files and preserves transcoded default otherwise', () => {
      const svc = new AudioService(createMockVpsSettings());
      try {
        const validAacSource = {
          sourceType: 'file' as const,
          uri: m4aFile,
          codec: 'aac',
          container: 'm4a',
          sampleRateHz: 48000,
          channels: 2,
          allowAudioCopy: true,
        };
        expect(svc.canRemuxAudioCopy(validAacSource)).toBe(true);
        const copyArgs = svc.buildFfmpegArgs(validAacSource, 128);
        expect(copyArgs).toContain('-c:a');
        expect(copyArgs[copyArgs.indexOf('-c:a') + 1]).toBe('copy');
        expect(copyArgs).not.toContain('-ar');
        expect(copyArgs).not.toContain('-ac');

        // Reject heterogeneous sample rate (44100), non-aac, non-file URL, or missing metadata
        for (const bad of [
          { ...validAacSource, sampleRateHz: 44100 },
          { ...validAacSource, channels: 1 },
          { ...validAacSource, codec: 'mp3', uri: mp3File, container: 'mp3' },
          { ...validAacSource, sourceType: 'url' as const, uri: 'https://cdn.example.com/a.m4a' },
          { sourceType: 'file' as const, uri: m4aFile, allowAudioCopy: true },
        ]) {
          expect(svc.canRemuxAudioCopy(bad)).toBe(false);
          const args = svc.buildFfmpegArgs(bad, 128);
          expect(args[args.indexOf('-c:a') + 1]).toBe('aac');
          expect(args).toContain('-ar');
          expect(args).toContain('48000');
        }
      } finally {
        svc.onModuleDestroy();
      }
    });

    it('streams real fMP4 init + fragments, emits fragment diagnostics, and succeeds with conditional -c:a copy', async () => {
      if (!ffmpegAvailable) {
        return;
      }
      const svc = new AudioService(
        createMockVpsSettings(),
        undefined,
        undefined,
        new PlaybackPerformanceMetricsService(),
      );
      try {
        await svc.probeFfmpegCapabilities();

        const runStream = async (allowAudioCopy: boolean) => {
          const roomId = allowAudioCopy ? 'room-copy-1' : 'room-aac-1';
          const frames: Buffer[] = [];
          let started = false;
          let ended = false;
          let endResolve: () => void = () => {};
          const donePromise = new Promise<void>((res) => {
            endResolve = res;
          });

          svc.markSessionType(roomId, 'jam');
          svc.addListener(roomId, 'listener-1', (chunk) => frames.push(chunk));

          await svc.startStream(
            roomId,
            {
              sourceType: 'file',
              uri: m4aFile,
              codec: 'aac',
              container: 'm4a',
              sampleRateHz: 48000,
              channels: 2,
              allowAudioCopy,
            },
            () => {
              ended = true;
              endResolve();
            },
            () => {
              started = true;
            },
          );

          await donePromise;
          const diag = svc.getStreamDiagnostics(roomId);
          return { frames, started, ended, diag };
        };

        const transcodeRes = await runStream(false);
        expect(transcodeRes.started).toBe(true);
        expect(transcodeRes.ended).toBe(true);
        expect(transcodeRes.frames.length).toBeGreaterThanOrEqual(2);
        expect(transcodeRes.diag?.fragmentCount).toBeGreaterThanOrEqual(1);
        expect(transcodeRes.diag?.lastFragmentSizeBytes).toBeGreaterThan(0);
        expect(transcodeRes.diag?.audioCopyActive).toBe(false);

        const copyRes = await runStream(true);
        expect(copyRes.started).toBe(true);
        expect(copyRes.ended).toBe(true);
        expect(copyRes.frames.length).toBeGreaterThanOrEqual(2);
        expect(copyRes.diag?.fragmentCount).toBeGreaterThanOrEqual(1);
        expect(copyRes.diag?.audioCopyActive).toBe(true);

        const summary = svc.getStreamingDiagnosticsSummary();
        expect(summary.spawnCount).toBe(2);
        expect(summary.initSegmentCount).toBe(2);
        expect(summary.fragmentCount).toBeGreaterThanOrEqual(2);
        expect(summary.audioCopyStreamsCount).toBe(1);
        expect(summary.transcodedStreamsCount).toBe(1);
        expect(summary.abnormalExitCount).toBe(0);
      } finally {
        svc.onModuleDestroy();
      }
    }, 15000);
  });

  describe('Personal Idle Zero-Listener Reaper, Session Classification & Cleanup Metrics', () => {
    function createFakeAudioServiceWithMockSpawn() {
      const childProcess = require('child_process');
      const procs: Array<EventEmitter & { pid: number; killed: boolean; exitCode: number | null; stdout: EventEmitter; stderr: EventEmitter; kill: jest.Mock }> = [];
      const spawnSpy = jest.spyOn(childProcess, 'spawn').mockImplementation(() => {
        const proc = new EventEmitter() as EventEmitter & {
          pid: number;
          killed: boolean;
          exitCode: number | null;
          stdout: EventEmitter;
          stderr: EventEmitter;
          kill: jest.Mock;
        };
        proc.pid = 40000 + procs.length;
        proc.killed = false;
        proc.exitCode = null;
        proc.stdout = new EventEmitter();
        proc.stderr = new EventEmitter();
        proc.kill = jest.fn(() => {
          proc.killed = true;
          proc.exitCode = 0;
        });
        procs.push(proc);
        return proc;
      });
      const svc = new AudioService(createMockVpsSettings());
      return { svc, procs, spawnSpy };
    }

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('reaps Personal stream after zero-listener grace period, cancels reap if listener reconnects, and spares Twin/Jam streams', async () => {
      const { svc, procs } = createFakeAudioServiceWithMockSpawn();
      svc.setPersonalIdleGraceMs(60);

      try {
        const personalUserId = 'a1111111-1111-4111-a111-111111111111';
        svc.markSessionType(personalUserId, 'personal');
        svc.addListener(personalUserId, 'conn-1', jest.fn());
        await svc.startStream(
          personalUserId,
          { sourceType: 'file', uri: '/audio/p1.mp3' },
          jest.fn(),
        );

        expect(svc.getActiveEncoderCount()).toBe(1);
        const activeSnap = svc.getActiveStreamsSnapshot();
        expect(activeSnap[0]?.sessionType).toBe('personal');
        expect(svc.getStreamDiagnostics(personalUserId)?.sessionType).toBe('personal');

        // Remove listener -> wait grace period -> FFmpeg reaped
        svc.removeListener(personalUserId, 'conn-1');
        await new Promise((r) => setTimeout(r, 120));
        expect(procs[0].kill).toHaveBeenCalledWith('SIGTERM');
        expect(svc.getActiveEncoderCount()).toBe(0);
        expect(svc.getStreamingDiagnosticsSummary().graceReapedCount).toBe(1);

        // Start again and reconnect BEFORE grace period expires -> stream stays alive
        svc.addListener(personalUserId, 'conn-2', jest.fn());
        await svc.startStream(
          personalUserId,
          { sourceType: 'file', uri: '/audio/p2.mp3' },
          jest.fn(),
        );
        svc.removeListener(personalUserId, 'conn-2');
        await new Promise((r) => setTimeout(r, 20));
        svc.addListener(personalUserId, 'conn-3', jest.fn());
        await new Promise((r) => setTimeout(r, 100));
        expect(procs[1].kill).not.toHaveBeenCalled();
        expect(svc.getActiveEncoderCount()).toBe(1);

        // Twin/Jam room reaching 0 listeners MUST NOT reap stream automatically
        const jamRoomId = 'b2222222-2222-4222-b222-222222222222';
        svc.markSessionType(jamRoomId, 'jam');
        svc.addListener(jamRoomId, 'jam-conn-1', jest.fn());
        await svc.startStream(
          jamRoomId,
          { sourceType: 'file', uri: '/audio/jam.mp3' },
          jest.fn(),
        );
        svc.removeListener(jamRoomId, 'jam-conn-1');
        await new Promise((r) => setTimeout(r, 120));
        expect(procs[2].kill).not.toHaveBeenCalled();
        expect(svc.getActiveEncoderCount()).toBe(2);

        // Idempotent cleanup and abnormal exit tracking
        const onErr = jest.fn();
        await svc.startStream('err-room', { sourceType: 'file', uri: '/audio/bad.mp3' }, jest.fn(), undefined, onErr);
        procs[3].emit('close', 1, null);
        expect(onErr).toHaveBeenCalled();
        expect(svc.getStreamingDiagnosticsSummary().abnormalExitCount).toBe(1);

        svc.stopStream('err-room');
        svc.destroyRoom('err-room');
        svc.destroyRoom('err-room');
        expect(svc.getStreamingDiagnosticsSummary().avgCleanupDurationMs).toBeGreaterThanOrEqual(0);
        expect(svc.getStreamingDiagnosticsSummary().maxCleanupDurationMs).toBeGreaterThanOrEqual(0);
      } finally {
        svc.onModuleDestroy();
      }
    });
  });

  describe('WsBroadcasterService & OperationsTelemetryService Diagnostics', () => {
    it('tracks WS audio frame deliveries, backpressure throttles, and exposes event-loop + streaming telemetry safely', async () => {
      const audioSvc = new AudioService(createMockVpsSettings());
      const perfMetrics = new PlaybackPerformanceMetricsService();
      const broadcaster = new WsBroadcasterService();
      const telemetry = new OperationsTelemetryService(perfMetrics, audioSvc, broadcaster);

      try {
        const makeWsClient = (id: string, bufferedAmount: number) => ({
          readyState: WebSocket.OPEN,
          bufferedAmount,
          data: { connectionId: id, userId: `u-${id}`, roomId: 'room-ws-1', synced: true, isResyncing: false },
          send: jest.fn(),
          close: jest.fn(),
          terminate: jest.fn(),
        });

        const healthy = makeWsClient('c1', 1024);
        const pressured = makeWsClient('c2', 600_000);
        const overflowed = makeWsClient('c3', 3_000_000);

        broadcaster.addClient('room-ws-1', healthy as never);
        broadcaster.addClient('room-ws-1', pressured as never);
        broadcaster.addClient('room-ws-1', overflowed as never);

        broadcaster.broadcastBinaryAudio('room-ws-1', Buffer.from([1, 2, 3, 4]));
        expect(healthy.send).toHaveBeenCalledTimes(1);
        expect(pressured.data.synced).toBe(false);
        expect(overflowed.close).toHaveBeenCalledWith(
          WsCloseCode.BufferOverflow,
          expect.any(String),
        );

        await new Promise((r) => setTimeout(r, 30));
        const snap = telemetry.getSnapshot();
        expect(snap.websocket).toMatchObject({
          connectedRooms: 1,
          connectedClients: 2,
          audioFramesSent: 1,
          backpressureThrottles: 1,
          overflowTerminations: 1,
          maxBufferedAmountBytes: 3_000_000,
        });
        expect(snap.streaming).toBeDefined();
        expect(snap.eventLoop).toBeDefined();
        expect(snap.eventLoop!.utilization).toBeGreaterThanOrEqual(0);
        expect(snap.eventLoop!.utilization).toBeLessThanOrEqual(1);
      } finally {
        telemetry.onModuleDestroy();
        audioSvc.onModuleDestroy();
      }
    });
  });

  describe('RoomsController HTTP 206 Byte Range & Stream Cleanup Hardening', () => {
    it('adds ETag, nosniff headers, handles 0-byte edge cases, and destroys open ReadStream on premature client disconnect', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-m832-206-'));
      const audioFile = path.join(tmpDir, 'sample.flac');
      const emptyFile = path.join(tmpDir, 'empty.flac');
      fs.writeFileSync(audioFile, Buffer.from('0123456789ABCDEFGHIJ'));
      fs.writeFileSync(emptyFile, Buffer.alloc(0));

      try {
        let activeSize = 20;
        let activePath = audioFile;
        const mockPlaybackSvc = {
          resolveVaultAudioFileForRoom: jest.fn(async () => ({
            track: { id: 'track-uuid-1' },
            filePath: activePath,
            mimeType: 'audio/flac',
            sizeBytes: activeSize,
          })),
        };
        const ctrl = new RoomsController({} as never, mockPlaybackSvc as never);
        const user = { id: 'user-1' } as User;

        const makeReply = () => {
          const headers: Record<string, string> = {};
          const rawEmitter = new EventEmitter() as EventEmitter & { writableEnded: boolean };
          rawEmitter.writableEnded = false;
          let statusCode = 200;
          let payload: unknown;
          const reply: any = {
            raw: rawEmitter,
            code: jest.fn((c: number) => {
              statusCode = c;
              return reply;
            }),
            header: jest.fn((k: string, v: string) => {
              headers[k.toLowerCase()] = v;
              return reply;
            }),
            send: jest.fn((p: unknown) => {
              payload = p;
              return reply;
            }),
            _get: () => ({ statusCode, headers, payload, rawEmitter }),
          };
          return reply;
        };

        // 1. Suffix byte range bytes=-5 -> last 5 bytes ("FGHIJ") + ETag/nosniff
        const rSuffix = makeReply();
        await ctrl.streamExperimentalVaultAudio('room-1', user, rSuffix as never, 'bytes=-5');
        const suffixState = rSuffix._get();
        expect(suffixState.statusCode).toBe(206);
        expect(suffixState.headers['content-range']).toBe('bytes 15-19/20');
        expect(suffixState.headers['content-length']).toBe('5');
        expect(suffixState.headers['etag']).toBe('"vault-track-uuid-1-20"');
        expect(suffixState.headers['x-content-type-options']).toBe('nosniff');

        const s1 = suffixState.payload as fs.ReadStream;
        const chunks: Buffer[] = [];
        await new Promise<void>((res) => {
          s1.on('data', (c: Buffer) => chunks.push(c));
          s1.on('end', res);
        });
        expect(Buffer.concat(chunks).toString()).toBe('FGHIJ');

        // 2. Client disconnect ('close' on raw response) destroys active file ReadStream cleanly
        const rAbort = makeReply();
        await ctrl.streamExperimentalVaultAudio('room-1', user, rAbort as never, 'bytes=0-19');
        const abortStream = rAbort._get().payload as fs.ReadStream;
        rAbort._get().rawEmitter.emit('close');
        await new Promise((r) => setTimeout(r, 20));
        expect(abortStream.destroyed).toBe(true);

        // 3. Invalid suffix bytes=-0 -> 416
        const rZeroSuffix = makeReply();
        await ctrl.streamExperimentalVaultAudio('room-1', user, rZeroSuffix as never, 'bytes=-0');
        expect(rZeroSuffix._get().statusCode).toBe(416);

        // 4. 0-byte file handles both full 200 (empty Buffer) and range 416 safely
        activePath = emptyFile;
        activeSize = 0;
        const rEmptyFull = makeReply();
        await ctrl.streamExperimentalVaultAudio('room-1', user, rEmptyFull as never);
        expect(rEmptyFull._get().statusCode).toBe(200);
        expect(Buffer.isBuffer(rEmptyFull._get().payload)).toBe(true);

        const rEmptyRange = makeReply();
        await ctrl.streamExperimentalVaultAudio('room-1', user, rEmptyRange as never, 'bytes=0-');
        expect(rEmptyRange._get().statusCode).toBe(416);
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {}
      }
    });
  });
});
