import { EventEmitter } from 'events';

export interface Mp4Box {
  type: string;
  size: number;
  data: Buffer;
}

export interface Mp4BoxParserOptions {
  onInitSegment?: (initSegment: Buffer) => void;
  onMediaFragment?: (mediaFragment: Buffer) => void;
  onBox?: (box: Mp4Box) => void;
  onError?: (err: Error) => void;
}

/**
 * Stateful MP4 Box Parser
 *
 * Buffers arbitrary chunk sizes emitted by FFmpeg stdout pipe,
 * extracts 4-byte box size headers (and 64-bit extended sizes),
 * emits complete MP4 boxes, combines `ftyp` + `moov` into the authoritative
 * `initSegment`, and pairs `moof` + `mdat` into complete media fragments.
 */
export class Mp4BoxParser extends EventEmitter {
  private buffer: Buffer = Buffer.alloc(0);
  private ftypBox: Buffer | null = null;
  private moovBox: Buffer | null = null;
  private initSegment: Buffer | null = null;
  private pendingMoof: Buffer | null = null;

  constructor(options?: Mp4BoxParserOptions) {
    super();
    if (options?.onInitSegment) this.on('initSegment', options.onInitSegment);
    if (options?.onMediaFragment) this.on('mediaFragment', options.onMediaFragment);
    if (options?.onBox) this.on('box', options.onBox);
    if (options?.onError) this.on('error', options.onError);
  }

  /**
   * Pushes an arbitrary chunk of data from the FFmpeg stdout stream.
   */
  public push(chunk: Buffer): void {
    if (!chunk || chunk.length === 0) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.processBuffer();
  }

  /**
   * Processes accumulated bytes in the buffer and extracts complete boxes.
   */
  private processBuffer(): void {
    while (this.buffer.length >= 8) {
      let boxSize = this.buffer.readUInt32BE(0);
      const boxType = this.buffer.subarray(4, 8).toString('ascii');
      let headerSize = 8;

      if (boxSize === 1) {
        // 64-bit extended box size
        if (this.buffer.length < 16) {
          // Wait for full 16-byte header
          break;
        }
        const extendedSize = this.buffer.readBigUInt64BE(8);
        if (extendedSize > BigInt(Number.MAX_SAFE_INTEGER)) {
          this.emit('error', new Error(`MP4 extended box size ${extendedSize.toString()} exceeds MAX_SAFE_INTEGER`));
          this.reset();
          return;
        }
        boxSize = Number(extendedSize);
        headerSize = 16;
      } else if (boxSize === 0) {
        // In live streamed fragmented MP4 pipes, zero size (box extends to EOF) is invalid/unsupported
        this.emit('error', new Error(`Encountered unsupported zero-size MP4 box '${boxType}' in stream`));
        this.reset();
        return;
      }

      if (boxSize < headerSize) {
        this.emit('error', new Error(`Invalid MP4 box size ${boxSize} for type '${boxType}' (less than header ${headerSize})`));
        this.reset();
        return;
      }

      if (this.buffer.length < boxSize) {
        // Full box not yet received; wait for next chunk
        break;
      }

      // Slice out the complete box
      const boxData = Buffer.from(this.buffer.subarray(0, boxSize));
      this.buffer = Buffer.from(this.buffer.subarray(boxSize));

      this.handleBox(boxType, boxData);
    }
  }

  /**
   * Internal box dispatcher.
   */
  private handleBox(type: string, data: Buffer): void {
    this.emit('box', { type, size: data.length, data });

    if (type === 'ftyp') {
      this.ftypBox = data;
      if (this.moovBox) {
        this.initSegment = Buffer.concat([this.ftypBox, this.moovBox]);
        this.emit('initSegment', this.initSegment);
      }
    } else if (type === 'moov') {
      this.moovBox = data;
      if (this.ftypBox) {
        this.initSegment = Buffer.concat([this.ftypBox, this.moovBox]);
        this.emit('initSegment', this.initSegment);
      } else {
        // Handle stream containing moov without preceding ftyp
        this.initSegment = this.moovBox;
        this.emit('initSegment', this.initSegment);
      }
    } else if (type === 'moof') {
      this.pendingMoof = data;
    } else if (type === 'mdat') {
      if (this.pendingMoof) {
        const fragment = Buffer.concat([this.pendingMoof, data]);
        this.pendingMoof = null;
        this.emit('mediaFragment', fragment);
      } else {
        // Standalone mdat without preceding moof
        this.emit('mediaFragment', data);
      }
    }
  }

  /**
   * Returns the current cached init segment (ftyp + moov) if extracted.
   */
  public getInitSegment(): Buffer | null {
    return this.initSegment;
  }

  /**
   * Resets all internal buffers and state.
   */
  public reset(): void {
    this.buffer = Buffer.alloc(0);
    this.ftypBox = null;
    this.moovBox = null;
    this.initSegment = null;
    this.pendingMoof = null;
  }
}
