import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AudioService } from './audio.service';

describe('M8.2.2 AudioService FFmpeg Stability & Deterministic Fixture', () => {
  let tmpDir: string;
  let wavPath: string;
  let audioService: AudioService;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-m822-'));
    wavPath = path.join(tmpDir, 'deterministic-test.wav');
    // Write a minimal valid 44-byte WAV header + 0.1s silence (deterministic, no untracked files needed)
    const sampleRate = 8000;
    const numSamples = 800;
    const dataSize = numSamples * 2;
    const buf = Buffer.alloc(44 + dataSize);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + dataSize, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(dataSize, 40);
    fs.writeFileSync(wavPath, buf);
  });

  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  beforeEach(() => {
    audioService = new AudioService({
      getActiveConfig: jest.fn().mockResolvedValue(null),
    } as any);
  });

  it('constructs FFmpeg args with -ss and -re before -i (without FFmpeg 9.1-incompatible pre-input -thread_queue_size) and -frag_duration 200000', () => {
    const args = audioService.buildFfmpegArgs(
      { sourceType: 'file', uri: wavPath, seekPositionMs: 45_000 },
      128,
    );

    expect(fs.existsSync(wavPath)).toBe(true);
    expect(args).toContain('-ss');
    expect(args).toContain('-re');
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'));
    expect(args.indexOf('-re')).toBeLessThan(args.indexOf('-i'));
    const threadQueueIdx = args.indexOf('-thread_queue_size');
    if (threadQueueIdx !== -1) {
      expect(threadQueueIdx).toBeGreaterThan(args.indexOf('-i'));
    }
    const fragIdx = args.indexOf('-frag_duration');
    expect(fragIdx).toBeGreaterThan(-1);
    expect(args[fragIdx + 1]).toBe('200000');
  });

  it('adds -rw_timeout for URL streaming sources to prevent silent HTTP/R2 stalls', () => {
    const args = audioService.buildFfmpegArgs(
      {
        sourceType: 'url',
        uri: 'https://r2.example.com/audio.flac?X-Amz-Signature=secret',
        storageBackend: 'cloudflare_r2',
      },
      128,
    );

    expect(args).toContain('-rw_timeout');
    expect(args).toContain('-seekable');
    expect(audioService.sanitizeStderr(args.join(' '))).not.toContain('secret');
  });
});
