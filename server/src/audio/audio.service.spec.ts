import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import * as childProcess from 'child_process';
import { PassThrough } from 'stream';
import { EventEmitter } from 'events';
import { AudioService } from './audio.service';
import { Mp4BoxParser } from './mp4-box-parser';
import { VpsSettingsService } from '../vps-settings/vps-settings.service';
import {
  AudioFrameFlags,
  PROTOCOL_VERSION,
  WsOpCode,
} from '../rooms/gateway/ws-types';
import { BALANCED_PRESET } from '../vps-settings/vps-settings.presets';

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  return {
    ...actual,
    spawn: jest.fn(),
  };
});

/**
 * Helper to construct an MP4 box buffer.
 */
function createBox(type: string, payload: Buffer): Buffer {
  const size = payload.length + 8;
  const header = Buffer.alloc(8);
  header.writeUInt32BE(size, 0);
  header.write(type, 4, 4, 'ascii');
  return Buffer.concat([header, payload]);
}

/**
 * Helper to construct a 64-bit extended size MP4 box buffer.
 */
function createExtendedBox(type: string, payload: Buffer): Buffer {
  const size = payload.length + 16;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(1, 0); // size = 1 indicates 64-bit size follows
  header.write(type, 4, 4, 'ascii');
  header.writeBigUInt64BE(BigInt(size), 8);
  return Buffer.concat([header, payload]);
}

class MockChildProcess extends EventEmitter {
  public stdout = new PassThrough();
  public stderr = new PassThrough();
  public pid = 12345;
  public killed = false;

  public kill = jest.fn((signal?: string) => {
    this.killed = true;
    this.emit('close', null, (signal as NodeJS.Signals) || 'SIGTERM');
    return true;
  });
}

describe('Audio Module & Services', () => {
  describe('Mp4BoxParser', () => {
    let parser: Mp4BoxParser;

    beforeEach(() => {
      parser = new Mp4BoxParser();
    });

    afterEach(() => {
      parser.reset();
    });

    it('should parse a single complete box', (done) => {
      const payload = Buffer.from('hello-mp4-payload');
      const box = createBox('free', payload);

      parser.on('box', (parsedBox) => {
        expect(parsedBox.type).toBe('free');
        expect(parsedBox.size).toBe(box.length);
        expect(parsedBox.data.equals(box)).toBe(true);
        done();
      });

      parser.push(box);
    });

    it('should parse a 64-bit extended size box', (done) => {
      const payload = Buffer.from('extended-box-data-bytes');
      const box = createExtendedBox('wide', payload);

      parser.on('box', (parsedBox) => {
        expect(parsedBox.type).toBe('wide');
        expect(parsedBox.size).toBe(box.length);
        expect(parsedBox.data.equals(box)).toBe(true);
        done();
      });

      parser.push(box);
    });

    it('should combine ftyp and moov into an initSegment', (done) => {
      const ftyp = createBox('ftyp', Buffer.from('isomiso2mp41'));
      const moov = createBox('moov', Buffer.from('movie-header-data'));
      const expectedInit = Buffer.concat([ftyp, moov]);

      parser.on('initSegment', (initSegment) => {
        expect(initSegment.equals(expectedInit)).toBe(true);
        expect(parser.getInitSegment()?.equals(expectedInit)).toBe(true);
        done();
      });

      parser.push(ftyp);
      parser.push(moov);
    });

    it('should pair moof and mdat into a complete mediaFragment', (done) => {
      const moof = createBox('moof', Buffer.from('fragment-header-data'));
      const mdat = createBox('mdat', Buffer.from('audio-samples-data'));
      const expectedFragment = Buffer.concat([moof, mdat]);

      parser.on('mediaFragment', (fragment) => {
        expect(fragment.equals(expectedFragment)).toBe(true);
        done();
      });

      parser.push(moof);
      parser.push(mdat);
    });

    it('should correctly parse across arbitrary chunk boundaries (1-byte chunks)', (done) => {
      const ftyp = createBox('ftyp', Buffer.from('isom_brand'));
      const moov = createBox('moov', Buffer.from('moov_metadata'));
      const moof = createBox('moof', Buffer.from('moof_frag_1'));
      const mdat = createBox('mdat', Buffer.from('mdat_audio_1'));

      const fullStream = Buffer.concat([ftyp, moov, moof, mdat]);
      let initSegmentReceived = false;
      let mediaFragmentReceived = false;

      parser.on('initSegment', (init) => {
        expect(init.equals(Buffer.concat([ftyp, moov]))).toBe(true);
        initSegmentReceived = true;
      });

      parser.on('mediaFragment', (frag) => {
        expect(frag.equals(Buffer.concat([moof, mdat]))).toBe(true);
        mediaFragmentReceived = true;
        expect(initSegmentReceived).toBe(true);
        done();
      });

      // Push byte-by-byte to rigorously test arbitrary chunk boundary accumulation
      for (let i = 0; i < fullStream.length; i++) {
        parser.push(fullStream.subarray(i, i + 1));
      }
    });

    it('should parse multiple boxes delivered in a single chunk', () => {
      const box1 = createBox('free', Buffer.from('data1'));
      const box2 = createBox('free', Buffer.from('data2'));
      const box3 = createBox('free', Buffer.from('data3'));

      const receivedBoxes: string[] = [];
      parser.on('box', (b) => {
        receivedBoxes.push(b.type);
      });

      parser.push(Buffer.concat([box1, box2, box3]));
      expect(receivedBoxes).toEqual(['free', 'free', 'free']);
    });

    it('should emit error and reset on invalid box size (< 8)', (done) => {
      const invalidHeader = Buffer.alloc(8);
      invalidHeader.writeUInt32BE(4, 0); // size 4 is smaller than 8 byte header
      invalidHeader.write('ftyp', 4, 4, 'ascii');

      parser.on('error', (err) => {
        expect(err.message).toMatch(/Invalid MP4 box size/);
        expect(parser.getInitSegment()).toBeNull();
        done();
      });

      parser.push(invalidHeader);
    });

    it('should emit error on zero box size in streaming pipe', (done) => {
      const zeroSizeHeader = Buffer.alloc(8);
      zeroSizeHeader.writeUInt32BE(0, 0); // size 0
      zeroSizeHeader.write('mdat', 4, 4, 'ascii');

      parser.on('error', (err) => {
        expect(err.message).toMatch(/unsupported zero-size MP4 box/);
        done();
      });

      parser.push(zeroSizeHeader);
    });

    it('should reset internal state and buffers', () => {
      const ftyp = createBox('ftyp', Buffer.from('brand'));
      parser.push(ftyp);
      parser.reset();
      expect(parser.getInitSegment()).toBeNull();
    });
  });

  describe('AudioService', () => {
    let service: AudioService;
    let vpsSettingsService: VpsSettingsService;
    let mockChild: MockChildProcess;
    const mockSpawn = childProcess.spawn as jest.MockedFunction<
      typeof childProcess.spawn
    >;

    const roomId = '7e31e28b-95d9-4594-944f-65b45fbb9719';

    beforeEach(async () => {
      mockChild = new MockChildProcess();
      mockSpawn.mockReset();
      mockSpawn.mockReturnValue(
        mockChild as unknown as childProcess.ChildProcess,
      );

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AudioService,
          {
            provide: VpsSettingsService,
            useValue: {
              getActiveConfig: jest.fn(() => ({
                ...BALANCED_PRESET,
                streaming: {
                  ...BALANCED_PRESET.streaming,
                  max_active_room_encoders: 3,
                  room_audio_bitrate: 160,
                },
              })),
            },
          },
          {
            provide: ConfigService,
            useValue: {
              get: jest.fn((key: string, defaultValue?: any) => defaultValue),
            },
          },
        ],
      }).compile();

      service = module.get<AudioService>(AudioService);
      vpsSettingsService = module.get<VpsSettingsService>(VpsSettingsService);
    });

    afterEach(() => {
      if (service) {
        service.destroyRoom(roomId);
      }
    });

    describe('FFmpeg Startup & Command Arguments', () => {
      it('should spawn FFmpeg with correct arguments for local file source', async () => {
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.flac' },
          jest.fn(),
        );

        expect(mockSpawn).toHaveBeenCalledTimes(1);
        const [bin, args] = mockSpawn.mock.calls[0];
        expect(bin).toBe('ffmpeg');

        expect(args).toContain('-re');
        expect(args).toContain('-i');
        expect(args.indexOf('-re')).toBeLessThan(args.indexOf('-i'));
        expect(args).toContain('/music/track.flac');
        expect(args).toContain('-vn');
        expect(args).toContain('-map');
        expect(args).toContain('0:a:0');
        expect(args).toContain('-c:a');
        expect(args).toContain('aac');
        expect(args).toContain('-b:a');
        expect(args).toContain('160k'); // Bitrate from config
        expect(args).toContain('-ar');
        expect(args).toContain('48000');
        expect(args).toContain('-ac');
        expect(args).toContain('2');
        expect(args).toContain('-movflags');
        expect(args).toContain('empty_moov+default_base_moof');
        expect(args).toContain('-frag_duration');
        expect(args).toContain('200000');
        expect(args).toContain('-flush_packets');
        expect(args).toContain('1');
        expect(args).toContain('-f');
        expect(args).toContain('mp4');
        expect(args).toContain('pipe:1');

        // File source should NOT include -reconnect
        expect(args).not.toContain('-reconnect');
      });

      it('should include -reconnect arguments for URL streaming sources', async () => {
        await service.startStream(
          roomId,
          { sourceType: 'url', uri: 'https://stream.example.com/live.aac' },
          jest.fn(),
        );

        const [, args] = mockSpawn.mock.calls[0];
        expect(args).toContain('-reconnect');
        expect(args).toContain('1');
        expect(args).toContain('-reconnect_streamed');
        expect(args).toContain('-reconnect_delay_max');
        expect(args).toContain('5');
      });

      it('should include -ss seek position when seekPositionMs is provided', async () => {
        await service.startStream(
          roomId,
          {
            sourceType: 'file',
            uri: '/music/track.mp3',
            seekPositionMs: 45500,
          },
          jest.fn(),
        );

        const [, args] = mockSpawn.mock.calls[0];
        expect(args).toContain('-ss');
        expect(args).toContain('45.500');
        expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
        expect(args.indexOf('-re')).toBeLessThan(args.indexOf('-i'));
      });

      it('should notify onError callback when FFmpeg exits abnormally with non-zero exit code', async () => {
        const onError = jest.fn();
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.flac' },
          jest.fn(),
          jest.fn(),
          onError,
        );

        mockChild.emit('close', 234, null);
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.stringContaining('FFmpeg exited with code 234'),
          }),
        );
      });

      it('should respect custom bitrate in AudioSourceDescriptor', async () => {
        await service.startStream(
          roomId,
          {
            sourceType: 'file',
            uri: '/music/track.mp3',
            bitrateKbps: 256,
          },
          jest.fn(),
        );

        const [, args] = mockSpawn.mock.calls[0];
        expect(args).toContain('-b:a');
        expect(args).toContain('256k');
      });

      it('should reject startStream if roomId or uri is empty', async () => {
        await expect(
          service.startStream(
            '',
            { sourceType: 'file', uri: '/music/track.mp3' },
            jest.fn(),
          ),
        ).rejects.toThrow(/Room ID is required/);

        await expect(
          service.startStream(
            roomId,
            { sourceType: 'file', uri: '' },
            jest.fn(),
          ),
        ).rejects.toThrow(/Source URI is required/);
      });
    });

    describe('State Management & Diagnostic Info', () => {
      it('should provide accurate stream state diagnostics', async () => {
        expect(service.getStreamState(roomId)).toBeNull();

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3', bitrateKbps: 192 },
          jest.fn(),
        );

        service.addListener(roomId, 'user-1', jest.fn());
        service.addListener(roomId, 'user-2', jest.fn());

        const state = service.getStreamState(roomId);
        expect(state).not.toBeNull();
        expect(state?.roomId).toBe(roomId);
        expect(state?.isPlaying).toBe(true);
        expect(state?.codec).toBe('aac');
        expect(state?.bitrateKbps).toBe(192);
        expect(state?.listenerCount).toBe(2);
        expect(state?.streamGeneration).toBe(1);
        expect(state?.hasInitSegment).toBe(false);
      });

      it('should track active room encoder counts', async () => {
        expect(service.getActiveEncoderCount()).toBe(0);

        await service.startStream(
          'room-a',
          { sourceType: 'file', uri: '/a.mp3' },
          jest.fn(),
        );
        expect(service.getActiveEncoderCount()).toBe(1);

        await service.startStream(
          'room-b',
          { sourceType: 'file', uri: '/b.mp3' },
          jest.fn(),
        );
        expect(service.getActiveEncoderCount()).toBe(2);

        service.stopStream('room-a');
        expect(service.getActiveEncoderCount()).toBe(1);

        service.destroyRoom('room-b');
        expect(service.getActiveEncoderCount()).toBe(0);
      });
    });

    describe('InitSegment Extraction, Wire Framing & Listener Callbacks', () => {
      it('should extract initSegment, format 32-byte header with flags 0x05, and notify listeners', async () => {
        const onTrackStart = jest.fn();
        const listenerCallback = jest.fn();

        service.addListener(roomId, 'listener-1', listenerCallback);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.mp3' },
          jest.fn(),
          onTrackStart,
        );

        const ftyp = createBox('ftyp', Buffer.from('isom_ftyp'));
        const moov = createBox('moov', Buffer.from('isom_moov'));

        // Push ftyp and moov via stdout stream
        mockChild.stdout.write(ftyp);
        mockChild.stdout.write(moov);

        expect(onTrackStart).toHaveBeenCalledTimes(1);
        expect(listenerCallback).toHaveBeenCalledTimes(1);

        const receivedFrame: Buffer = listenerCallback.mock.calls[0][0];
        expect(receivedFrame.length).toBe(32 + ftyp.length + moov.length);

        // Verify 32-Byte Header Layout:
        // [0]: Version (0x01)
        expect(receivedFrame[0]).toBe(PROTOCOL_VERSION);
        // [1]: OpCode (0x01 Audio)
        expect(receivedFrame[1]).toBe(WsOpCode.Audio);
        // [2]: Flags (0x05 = IsInitSegment (0x01) | Discontinuity (0x04))
        expect(receivedFrame[2]).toBe(
          AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
        );
        // [20-23]: StreamGeneration (uint32 BE = 1)
        expect(receivedFrame.readUInt32BE(20)).toBe(1);
        // [24-27]: SequenceNumber (uint32 BE = 0)
        expect(receivedFrame.readUInt32BE(24)).toBe(0);
        // [28-31]: PayloadLength
        expect(receivedFrame.readUInt32BE(28)).toBe(ftyp.length + moov.length);

        // Payload should match ftyp + moov
        const payload = receivedFrame.subarray(32);
        expect(payload.equals(Buffer.concat([ftyp, moov]))).toBe(true);

        // Cached init segment should be accessible
        const cached = service.getInitSegment(roomId);
        expect(cached?.equals(Buffer.concat([ftyp, moov]))).toBe(true);

        // Diagnostic state reflects hasInitSegment = true
        expect(service.getStreamState(roomId)?.hasInitSegment).toBe(true);
      });

      it('should pair moof and mdat into media fragments (Flags 0x02) with incrementing sequence numbers', async () => {
        const listenerCallback = jest.fn();
        service.addListener(roomId, 'listener-1', listenerCallback);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          jest.fn(),
        );

        // Send init segment first to sync listener
        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));
        expect(listenerCallback).toHaveBeenCalledTimes(1);

        // Emit first fragment (moof + mdat)
        const moof1 = createBox('moof', Buffer.from('moof-1'));
        const mdat1 = createBox('mdat', Buffer.from('sample-1'));
        mockChild.stdout.write(moof1);
        mockChild.stdout.write(mdat1);

        expect(listenerCallback).toHaveBeenCalledTimes(2);
        const fragFrame1: Buffer = listenerCallback.mock.calls[1][0];

        expect(fragFrame1[0]).toBe(PROTOCOL_VERSION);
        expect(fragFrame1[1]).toBe(WsOpCode.Audio);
        expect(fragFrame1[2]).toBe(AudioFrameFlags.IsMediaFragment); // 0x02
        expect(fragFrame1.readUInt32BE(20)).toBe(1); // Stream Generation
        expect(fragFrame1.readUInt32BE(24)).toBe(1); // Sequence Number 1
        expect(fragFrame1.subarray(32).equals(Buffer.concat([moof1, mdat1]))).toBe(
          true,
        );

        // Emit second fragment
        const moof2 = createBox('moof', Buffer.from('moof-2'));
        const mdat2 = createBox('mdat', Buffer.from('sample-2'));
        mockChild.stdout.write(moof2);
        mockChild.stdout.write(mdat2);

        expect(listenerCallback).toHaveBeenCalledTimes(3);
        const fragFrame2: Buffer = listenerCallback.mock.calls[2][0];
        expect(fragFrame2.readUInt32BE(24)).toBe(2); // Sequence Number 2
        expect(fragFrame2.subarray(32).equals(Buffer.concat([moof2, mdat2]))).toBe(
          true,
        );
      });
    });

    describe('Backpressure Unsync & Resync Flow', () => {
      it('should not dispatch media fragments to unsynced listeners', async () => {
        const listenerCallback = jest.fn();
        service.addListener(roomId, 'listener-1', listenerCallback);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          jest.fn(),
        );

        // InitSegment syncs listener
        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));
        expect(listenerCallback).toHaveBeenCalledTimes(1);

        // Simulate backpressure unsync
        service.unsyncListener(roomId, 'listener-1');

        // Output media fragment
        mockChild.stdout.write(createBox('moof', Buffer.from('moof-1')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('mdat-1')));

        // Listener should NOT have received fragment while unsynced
        expect(listenerCallback).toHaveBeenCalledTimes(1);
      });

      it('should resync listener by dispatching cached initSegment and restore media fragment delivery', async () => {
        const listenerCallback = jest.fn();
        service.addListener(roomId, 'listener-1', listenerCallback);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          jest.fn(),
        );

        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));
        expect(listenerCallback).toHaveBeenCalledTimes(1);

        // Unsync listener
        service.unsyncListener(roomId, 'listener-1');

        // Resync listener
        const resynced = service.resyncListener(roomId, 'listener-1');
        expect(resynced).toBe(true);
        expect(listenerCallback).toHaveBeenCalledTimes(2);

        const resyncFrame: Buffer = listenerCallback.mock.calls[1][0];
        expect(resyncFrame[2]).toBe(
          AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
        );
        expect(resyncFrame.readUInt32BE(24)).toBe(0);

        // Verify listener receives subsequent fragments now that it is resynced
        mockChild.stdout.write(createBox('moof', Buffer.from('moof-2')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('mdat-2')));
        expect(listenerCallback).toHaveBeenCalledTimes(3);
      });

      it('should return false when resyncing unknown room, listener, or when initSegment is missing', () => {
        expect(service.resyncListener('non-existent-room', 'listener-1')).toBe(
          false,
        );

        service.addListener(roomId, 'listener-1', jest.fn());
        // No stream started yet, so no cached init segment
        expect(service.resyncListener(roomId, 'listener-1')).toBe(false);

        // Unknown listener in room
        expect(service.resyncListener(roomId, 'unknown-user')).toBe(false);
      });

      it('should support pauseStream and resumeStream', async () => {
        const listenerCallback = jest.fn();
        service.addListener(roomId, 'listener-1', listenerCallback);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          jest.fn(),
        );

        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));
        expect(listenerCallback).toHaveBeenCalledTimes(1);

        // Pause stream
        service.pauseStream(roomId);
        expect(service.getStreamState(roomId)?.isPlaying).toBe(false);

        mockChild.stdout.write(createBox('moof', Buffer.from('moof-1')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('mdat-1')));
        // Fragment dropped while paused
        expect(listenerCallback).toHaveBeenCalledTimes(1);

        // Resume stream
        service.resumeStream(roomId);
        expect(service.getStreamState(roomId)?.isPlaying).toBe(true);

        mockChild.stdout.write(createBox('moof', Buffer.from('moof-2')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('mdat-2')));
        expect(listenerCallback).toHaveBeenCalledTimes(2);
      });
    });

    describe('Stream Generation & Invalidation', () => {
      it('should bump streamGeneration and invalidate cachedInitSegment when new track starts', async () => {
        const listenerCallback = jest.fn();
        service.addListener(roomId, 'listener-1', listenerCallback);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track-1.mp3' },
          jest.fn(),
        );

        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp-1')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov-1')));
        expect(service.getStreamState(roomId)?.streamGeneration).toBe(1);
        expect(service.getInitSegment(roomId)).not.toBeNull();

        // Start Track 2 on the same room
        const mockChild2 = new MockChildProcess();
        mockSpawn.mockReturnValueOnce(
          mockChild2 as unknown as childProcess.ChildProcess,
        );

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track-2.mp3' },
          jest.fn(),
        );

        // Generation incremented, old initSegment invalidated immediately
        expect(service.getStreamState(roomId)?.streamGeneration).toBe(2);
        expect(service.getInitSegment(roomId)).toBeNull();

        // Old child process killed
        expect(mockChild.kill).toHaveBeenCalled();

        // Send new init segment
        mockChild2.stdout.write(createBox('ftyp', Buffer.from('ftyp-2')));
        mockChild2.stdout.write(createBox('moov', Buffer.from('moov-2')));

        expect(service.getInitSegment(roomId)).not.toBeNull();
        expect(listenerCallback).toHaveBeenCalledTimes(2);

        const newInitFrame: Buffer = listenerCallback.mock.calls[1][0];
        expect(newInitFrame.readUInt32BE(20)).toBe(2); // StreamGeneration 2
      });
    });

    describe('Process Termination & Cleanup', () => {
      it('should terminate FFmpeg on stopStream and not fire onTrackEnd', async () => {
        const onTrackEnd = jest.fn();
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          onTrackEnd,
        );

        service.stopStream(roomId);

        expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');
        expect(service.getStreamState(roomId)?.isPlaying).toBe(false);
        expect(service.getActiveEncoderCount()).toBe(0);
        expect(onTrackEnd).not.toHaveBeenCalled();
      });

      it('should invoke onTrackEnd when FFmpeg exits cleanly (code 0)', async () => {
        const onTrackEnd = jest.fn();
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          onTrackEnd,
        );

        // Simulate natural track EOF
        mockChild.emit('close', 0, null);

        expect(onTrackEnd).toHaveBeenCalledTimes(1);
        expect(service.getActiveEncoderCount()).toBe(0);
      });

      it('should not invoke onTrackEnd when FFmpeg exits abnormally with non-zero code', async () => {
        const onTrackEnd = jest.fn();
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          onTrackEnd,
        );

        mockChild.emit('close', 1, null);

        expect(onTrackEnd).not.toHaveBeenCalled();
        expect(service.getActiveEncoderCount()).toBe(0);
      });

      it('should clean up all listeners and processes on destroyRoom', async () => {
        service.addListener(roomId, 'user-1', jest.fn());
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          jest.fn(),
        );

        service.destroyRoom(roomId);

        expect(mockChild.kill).toHaveBeenCalled();
        expect(service.getStreamState(roomId)).toBeNull();
        expect(service.getActiveEncoderCount()).toBe(0);
      });

      it('should terminate all active rooms onModuleDestroy and beforeApplicationShutdown', async () => {
        const mockChildA = new MockChildProcess();
        const mockChildB = new MockChildProcess();

        mockSpawn
          .mockReturnValueOnce(mockChildA as unknown as childProcess.ChildProcess)
          .mockReturnValueOnce(mockChildB as unknown as childProcess.ChildProcess);

        await service.startStream(
          'room-1',
          { sourceType: 'file', uri: '/1.mp3' },
          jest.fn(),
        );
        await service.startStream(
          'room-2',
          { sourceType: 'file', uri: '/2.mp3' },
          jest.fn(),
        );

        expect(service.getActiveEncoderCount()).toBe(2);

        service.onModuleDestroy();

        expect(mockChildA.kill).toHaveBeenCalled();
        expect(mockChildB.kill).toHaveBeenCalled();
        expect(service.getActiveEncoderCount()).toBe(0);

        // Also verify beforeApplicationShutdown hook works safely
        service.beforeApplicationShutdown();
        expect(service.getActiveEncoderCount()).toBe(0);
      });
    });

    describe('Quota & Concurrency Enforcement', () => {
      it('should enforce max_active_room_encoders quota via VpsSettingsService', async () => {
        // Preset allows max 3 active room encoders
        const mock1 = new MockChildProcess();
        const mock2 = new MockChildProcess();
        const mock3 = new MockChildProcess();

        mockSpawn
          .mockReturnValueOnce(mock1 as unknown as childProcess.ChildProcess)
          .mockReturnValueOnce(mock2 as unknown as childProcess.ChildProcess)
          .mockReturnValueOnce(mock3 as unknown as childProcess.ChildProcess);

        await service.startStream('room-1', { sourceType: 'file', uri: '/1.mp3' }, jest.fn());
        await service.startStream('room-2', { sourceType: 'file', uri: '/2.mp3' }, jest.fn());
        await service.startStream('room-3', { sourceType: 'file', uri: '/3.mp3' }, jest.fn());

        expect(service.getActiveEncoderCount()).toBe(3);

        // Attempting to start encoder #4 must throw quota error
        await expect(
          service.startStream('room-4', { sourceType: 'file', uri: '/4.mp3' }, jest.fn()),
        ).rejects.toThrow(/Active room encoder limit reached \(3\)/);

        // However, replacing a track in an already active room should succeed
        const mock1Replacement = new MockChildProcess();
        mockSpawn.mockReturnValueOnce(
          mock1Replacement as unknown as childProcess.ChildProcess,
        );

        await expect(
          service.startStream('room-1', { sourceType: 'file', uri: '/1-next.mp3' }, jest.fn()),
        ).resolves.not.toThrow();

        expect(service.getActiveEncoderCount()).toBe(3);

        // Clean up
        service.destroyRoom('room-1');
        service.destroyRoom('room-2');
        service.destroyRoom('room-3');
      });
    });

    describe('Error Handling', () => {
      it('should handle FFmpeg child process error event without crashing', async () => {
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/track.mp3' },
          jest.fn(),
        );

        // Emit process error
        mockChild.emit('error', new Error('Spawn failure'));

        const state = service.getStreamState(roomId);
        expect(state?.isPlaying).toBe(false);
      });

      it('should safely remove listeners via removeListener', () => {
        service.addListener(roomId, 'user-1', jest.fn());
        expect(service.getStreamState(roomId)?.listenerCount).toBe(1);

        service.removeListener(roomId, 'user-1');
        expect(service.getStreamState(roomId)?.listenerCount).toBe(0);
      });
    });

    describe('Audio Listener Synchronization & Ordering Scenarios', () => {
      it('Scenario 1 & 3: Late-joining listener receives cached init segment immediately on addListener and is marked synced only on success', async () => {
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.mp3' },
          jest.fn(),
        );

        // Emit init segment and fragment 1
        const ftyp = createBox('ftyp', Buffer.from('isom_ftyp'));
        const moov = createBox('moov', Buffer.from('isom_moov'));
        mockChild.stdout.write(ftyp);
        mockChild.stdout.write(moov);

        const moof1 = createBox('moof', Buffer.from('moof1'));
        const mdat1 = createBox('mdat', Buffer.from('mdat1'));
        mockChild.stdout.write(moof1);
        mockChild.stdout.write(mdat1);

        // Now late listener joins
        const lateListenerCb = jest.fn();
        service.addListener(roomId, 'late-listener', lateListenerCb);

        // Late listener should immediately receive the cached init segment
        expect(lateListenerCb).toHaveBeenCalledTimes(1);
        const initFrame: Buffer = lateListenerCb.mock.calls[0][0];
        expect(initFrame[0]).toBe(PROTOCOL_VERSION);
        expect(initFrame[1]).toBe(WsOpCode.Audio);
        expect((initFrame[2] & AudioFrameFlags.IsInitSegment)).not.toBe(0);
        expect(initFrame.readUInt32BE(20)).toBe(1); // Generation 1
        expect(initFrame.readUInt32BE(24)).toBe(0); // Sequence number 0

        // Emit fragment 2
        const moof2 = createBox('moof', Buffer.from('moof2'));
        const mdat2 = createBox('mdat', Buffer.from('mdat2'));
        mockChild.stdout.write(moof2);
        mockChild.stdout.write(mdat2);

        // Late listener receives fragment 2
        expect(lateListenerCb).toHaveBeenCalledTimes(2);
        const frag2Frame: Buffer = lateListenerCb.mock.calls[1][0];
        expect(frag2Frame.readUInt32BE(24)).toBe(2);
        expect((frag2Frame[2] & AudioFrameFlags.IsMediaFragment)).not.toBe(0);
      });

      it('Scenario 3 (failure branch): Listener whose callback throws on cached init segment delivery is NOT marked synced', async () => {
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.mp3' },
          jest.fn(),
        );

        const ftyp = createBox('ftyp', Buffer.from('isom_ftyp'));
        const moov = createBox('moov', Buffer.from('isom_moov'));
        mockChild.stdout.write(ftyp);
        mockChild.stdout.write(moov);

        // Throwing callback
        const throwingCb = jest.fn(() => {
          throw new Error('Socket write failure during init delivery');
        });

        service.addListener(roomId, 'failing-listener', throwingCb);
        expect(throwingCb).toHaveBeenCalledTimes(1);

        // Emit fragment 1
        mockChild.stdout.write(createBox('moof', Buffer.from('moof1')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('mdat1')));

        // Because delivery threw, listener.synced remained false -> media fragment must NOT be delivered
        expect(throwingCb).toHaveBeenCalledTimes(1);
      });

      it('Scenario 4 & 8: Multiple listeners joining at different times all receive initialization segment before fragments', async () => {
        const receivedSeq: Record<string, number[]> = {
          pre: [],
          mid: [],
          late: [],
        };

        const preCb = jest.fn((frame: Buffer) => {
          receivedSeq.pre.push(frame.readUInt32BE(24));
        });
        const midCb = jest.fn((frame: Buffer) => {
          receivedSeq.mid.push(frame.readUInt32BE(24));
        });
        const lateCb = jest.fn((frame: Buffer) => {
          receivedSeq.late.push(frame.readUInt32BE(24));
        });

        // 1. Pre-stream listener joins
        service.addListener(roomId, 'pre-listener', preCb);
        expect(preCb).toHaveBeenCalledTimes(0);

        // 2. Start stream and emit init segment
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.mp3' },
          jest.fn(),
        );
        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));

        expect(preCb).toHaveBeenCalledTimes(1); // Received init (seq 0)

        // 3. Emit fragment 1
        mockChild.stdout.write(createBox('moof', Buffer.from('m1')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d1')));
        expect(preCb).toHaveBeenCalledTimes(2); // Received frag 1 (seq 1)

        // 4. Mid listener joins after frag 1
        service.addListener(roomId, 'mid-listener', midCb);
        expect(midCb).toHaveBeenCalledTimes(1); // Received init (seq 0)

        // 5. Emit fragment 2
        mockChild.stdout.write(createBox('moof', Buffer.from('m2')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d2')));
        expect(preCb).toHaveBeenCalledTimes(3); // frag 2 (seq 2)
        expect(midCb).toHaveBeenCalledTimes(2); // frag 2 (seq 2)

        // 6. Late listener joins after frag 2
        service.addListener(roomId, 'late-listener', lateCb);
        expect(lateCb).toHaveBeenCalledTimes(1); // Received init (seq 0)

        // 7. Emit fragment 3
        mockChild.stdout.write(createBox('moof', Buffer.from('m3')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d3')));
        expect(preCb).toHaveBeenCalledTimes(4); // frag 3 (seq 3)
        expect(midCb).toHaveBeenCalledTimes(3); // frag 3 (seq 3)
        expect(lateCb).toHaveBeenCalledTimes(2); // frag 3 (seq 3)

        // Verify that every listener received sequence 0 (init) FIRST
        expect(receivedSeq.pre[0]).toBe(0);
        expect(receivedSeq.mid[0]).toBe(0);
        expect(receivedSeq.late[0]).toBe(0);

        // Verify received sequence numbers are strictly ordered
        expect(receivedSeq.pre).toEqual([0, 1, 2, 3]);
        expect(receivedSeq.mid).toEqual([0, 2, 3]);
        expect(receivedSeq.late).toEqual([0, 3]);
      });

      it('Scenario 5 & 6: Re-sync request delivers fresh initialization segment before resuming media fragments', async () => {
        const receivedFrames: Buffer[] = [];
        const listenerCb = jest.fn((buf: Buffer) => {
          receivedFrames.push(buf);
        });

        service.addListener(roomId, 'resync-client', listenerCb);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.mp3' },
          jest.fn(),
        );

        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));
        mockChild.stdout.write(createBox('moof', Buffer.from('m1')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d1')));

        expect(receivedFrames.length).toBe(2); // init (seq 0), frag 1 (seq 1)

        // Simulate backpressure unsync
        service.unsyncListener(roomId, 'resync-client');

        // Output fragment 2 while listener is unsynced
        mockChild.stdout.write(createBox('moof', Buffer.from('m2')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d2')));
        expect(receivedFrames.length).toBe(2); // frag 2 dropped for unsynced client

        // Listener requests resync
        const resynced = service.resyncListener(roomId, 'resync-client');
        expect(resynced).toBe(true);
        expect(receivedFrames.length).toBe(3); // received fresh init (seq 0, flags 0x05)

        const freshInit = receivedFrames[2];
        expect(freshInit[2]).toBe(
          AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity,
        );
        expect(freshInit.readUInt32BE(24)).toBe(0);

        // Output fragment 3 after resync
        mockChild.stdout.write(createBox('moof', Buffer.from('m3')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d3')));

        expect(receivedFrames.length).toBe(4);
        const frag3 = receivedFrames[3];
        expect(frag3.readUInt32BE(24)).toBe(3);
        expect((frag3[2] & AudioFrameFlags.IsMediaFragment)).not.toBe(0);
      });

      it('Scenario 7: Stream generation increment discards previous cachedInitSegment and resets listeners to synced = false', async () => {
        const listenerCb = jest.fn();
        service.addListener(roomId, 'user-gen-test', listenerCb);

        // Track 1
        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track1.mp3' },
          jest.fn(),
        );
        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp1')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov1')));
        expect(listenerCb).toHaveBeenCalledTimes(1);

        const initGen1 = listenerCb.mock.calls[0][0];
        expect(initGen1.readUInt32BE(20)).toBe(1);

        // Replace track (generation increments to 2)
        const mockChild2 = new MockChildProcess();
        mockSpawn.mockReturnValueOnce(
          mockChild2 as unknown as childProcess.ChildProcess,
        );

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track2.mp3' },
          jest.fn(),
        );

        // Listeners in room should be unsynced until generation 2 emits its init segment
        expect(service.getStreamState(roomId)?.streamGeneration).toBe(2);

        // If child 2 produces a media fragment without emitting init segment, it must NOT be delivered
        mockChild2.stdout.write(createBox('moof', Buffer.from('m2')));
        mockChild2.stdout.write(createBox('mdat', Buffer.from('d2')));
        expect(listenerCb).toHaveBeenCalledTimes(1); // Still 1

        // When child 2 emits generation 2 init segment:
        mockChild2.stdout.write(createBox('ftyp', Buffer.from('ftyp2')));
        mockChild2.stdout.write(createBox('moov', Buffer.from('moov2')));
        expect(listenerCb).toHaveBeenCalledTimes(2);

        const initGen2 = listenerCb.mock.calls[1][0];
        expect(initGen2.readUInt32BE(20)).toBe(2);
        expect(initGen2.readUInt32BE(24)).toBe(0);
      });

      it('Scenario 9: Stream stop and restart cleanly transitions listener synchronization state', async () => {
        const listenerCb = jest.fn();
        service.addListener(roomId, 'user-stop-start', listenerCb);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track1.mp3' },
          jest.fn(),
        );
        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));
        expect(listenerCb).toHaveBeenCalledTimes(1);

        // Stop stream
        service.stopStream(roomId);
        const stateStopped = service.getStreamState(roomId);
        expect(stateStopped?.isPlaying).toBe(false);
        expect(stateStopped?.hasInitSegment).toBe(false);

        // Next start
        const mockChildRestart = new MockChildProcess();
        mockSpawn.mockReturnValueOnce(
          mockChildRestart as unknown as childProcess.ChildProcess,
        );

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track2.mp3' },
          jest.fn(),
        );

        // stopStream incremented generation to 2; subsequent startStream incremented to 3
        expect(service.getStreamState(roomId)?.streamGeneration).toBe(3);

        // Late listener adding while restarting before init segment is ready does not receive stale init
        const lateRestartCb = jest.fn();
        service.addListener(roomId, 'late-restarted', lateRestartCb);
        expect(lateRestartCb).toHaveBeenCalledTimes(0);

        // Now emit generation 3 init segment
        mockChildRestart.stdout.write(createBox('ftyp', Buffer.from('ftyp2')));
        mockChildRestart.stdout.write(createBox('moov', Buffer.from('moov2')));

        expect(listenerCb).toHaveBeenCalledTimes(2);
        expect(lateRestartCb).toHaveBeenCalledTimes(1);

        expect(lateRestartCb.mock.calls[0][0].readUInt32BE(20)).toBe(3);
      });

      it('should support syncListener to explicitly re-enable fragment delivery', async () => {
        const listenerCb = jest.fn();
        service.addListener(roomId, 'sync-test-user', listenerCb);

        await service.startStream(
          roomId,
          { sourceType: 'file', uri: '/music/track.mp3' },
          jest.fn(),
        );
        mockChild.stdout.write(createBox('ftyp', Buffer.from('ftyp')));
        mockChild.stdout.write(createBox('moov', Buffer.from('moov')));
        expect(listenerCb).toHaveBeenCalledTimes(1);

        // Unsync
        service.unsyncListener(roomId, 'sync-test-user');

        // Fragment dropped while unsynced
        mockChild.stdout.write(createBox('moof', Buffer.from('m1')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d1')));
        expect(listenerCb).toHaveBeenCalledTimes(1);

        // Explicitly sync listener
        service.syncListener(roomId, 'sync-test-user');

        // Next fragment delivered
        mockChild.stdout.write(createBox('moof', Buffer.from('m2')));
        mockChild.stdout.write(createBox('mdat', Buffer.from('d2')));
        expect(listenerCb).toHaveBeenCalledTimes(2);
      });
    });
  });
});
