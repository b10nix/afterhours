/**
 * Binary Frame Decoder
 * Worker 3 Owned: Realtime Protocol & Binary Framing
 */

import {
  AudioFrameFlags,
  DecodedAudioFrame,
  PROTOCOL_VERSION,
  WsOpCode,
} from '../types/ws.types';

const textDecoder = new TextDecoder('utf-8');

/**
 * Convert 16 raw bytes into standard 8-4-4-4-12 UUID string
 */
export function bytesToUuid(bytes: Uint8Array, offset = 0): string {
  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += bytes[offset + i].toString(16).padStart(2, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export interface DecodedControlEnvelope<T = unknown> {
  version: number;
  opCode: WsOpCode;
  payloadLength: number;
  payload: T;
}

export type DecodedFrame =
  | { type: 'audio'; frame: DecodedAudioFrame }
  | { type: 'control'; envelope: DecodedControlEnvelope };

/**
 * Decodes a 32-byte binary audio frame (OpCode 0x01)
 */
export function decodeAudioFrame(
  buffer: ArrayBuffer | Uint8Array,
): DecodedAudioFrame | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  if (bytes.length < 32) {
    return null;
  }

  const version = bytes[0];
  const opCode = bytes[1];

  if (version !== PROTOCOL_VERSION || opCode !== WsOpCode.Audio) {
    return null;
  }

  const flags = bytes[2];
  // bytes[3] is reserved (0x00)

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const roomId = bytesToUuid(bytes, 4);
  const streamGeneration = view.getUint32(20, false);
  const sequenceNumber = view.getUint32(24, false);
  const payloadLength = view.getUint32(28, false);

  if (bytes.length < 32 + payloadLength) {
    return null;
  }

  const payload = bytes.subarray(32, 32 + payloadLength);

  const isInitSegment = (flags & AudioFrameFlags.IsInitSegment) !== 0;
  const isMediaFragment = (flags & AudioFrameFlags.IsMediaFragment) !== 0;
  const isDiscontinuity = (flags & AudioFrameFlags.Discontinuity) !== 0;

  return {
    version,
    opCode,
    flags,
    isInitSegment,
    isMediaFragment,
    isDiscontinuity,
    roomId,
    streamGeneration,
    sequenceNumber,
    payloadLength,
    payload,
  };
}

/**
 * Decodes a 6-byte control envelope (OpCodes 0x02..0x09)
 */
export function decodeControlEnvelope<T = unknown>(
  buffer: ArrayBuffer | Uint8Array,
): DecodedControlEnvelope<T> | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  if (bytes.length < 2) {
    return null;
  }

  const version = bytes[0];
  const opCode = bytes[1] as WsOpCode;

  if (version !== PROTOCOL_VERSION) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payloadLength = bytes.length >= 6 ? view.getUint32(2, false) : Math.max(0, bytes.length - 2);
  const payloadBytes = bytes.length >= 6
    ? bytes.subarray(6, Math.min(bytes.length, 6 + payloadLength))
    : bytes.subarray(2);

  let payload: T = {} as T;
  if (payloadBytes.length > 0) {
    try {
      const jsonStr = textDecoder.decode(payloadBytes);
      payload = JSON.parse(jsonStr) as T;
    } catch {
      payload = {} as T;
    }
  }

  return {
    version,
    opCode,
    payloadLength,
    payload,
  };
}

/**
 * General frame parser routing to audio or control frame decoder
 */
export function parseIncomingFrame(
  buffer: ArrayBuffer | Uint8Array,
): DecodedFrame | null {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 2) return null;

  const version = bytes[0];
  const opCode = bytes[1];

  if (version !== PROTOCOL_VERSION) return null;

  if (opCode === WsOpCode.Audio) {
    const frame = decodeAudioFrame(bytes);
    if (!frame) return null;
    return { type: 'audio', frame };
  }

  const envelope = decodeControlEnvelope(bytes);
  if (!envelope) return null;
  return { type: 'control', envelope };
}
