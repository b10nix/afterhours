/**
 * Unit Tests for Realtime Binary Framing, Encoders & Decoders
 * Worker 3 Owned: Realtime Protocol & Binary Framing
 */

import { describe, expect, it, vi } from 'vitest';
import {
  AudioFrameFlags,
  PROTOCOL_VERSION,
  WsOpCode,
} from '../types';
import {
  bytesToUuid,
  decodeAudioFrame,
  decodeControlEnvelope,
  parseIncomingFrame,
} from './frame-decoder';
import {
  encodeAuthHandshake,
  encodeChatMessage,
  encodeControlMessage,
  encodeHeartbeat,
  encodeListenerStatus,
  encodePingMeasure,
  encodeReaction,
  encodeResync,
  uuidToBytes,
} from './frame-encoder';
import { RoomSocket } from './room-socket';

describe('UUID conversion helpers', () => {
  it('converts UUID to bytes and back symmetrically', () => {
    const originalUuid = '12345678-1234-5678-1234-567812345678';
    const bytes = uuidToBytes(originalUuid);
    expect(bytes.length).toBe(16);

    const recovered = bytesToUuid(bytes);
    expect(recovered).toBe(originalUuid);
  });
});

describe('frame-encoder', () => {
  it('encodes AuthHandshake with 4-byte header and JSON body', () => {
    const ticket = 'a'.repeat(64);
    const roomId = 'b'.repeat(36);
    const frame = encodeAuthHandshake(ticket, roomId);

    expect(frame[0]).toBe(PROTOCOL_VERSION);
    expect(frame[1]).toBe(WsOpCode.AuthHandshake);

    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const payloadLen = view.getUint16(2, false);
    expect(frame.length).toBe(4 + payloadLen);

    const jsonStr = new TextDecoder().decode(frame.subarray(4));
    const parsed = JSON.parse(jsonStr);
    expect(parsed.ticket).toBe(ticket);
    expect(parsed.roomId).toBe(roomId);
  });

  it('encodes Personal Listening AuthHandshake with sessionId and isPersonal flag', () => {
    const ticket = 'a'.repeat(64);
    const userId = 'c'.repeat(36);
    const frame = encodeAuthHandshake(ticket, userId, true);

    const jsonStr = new TextDecoder().decode(frame.subarray(4));
    const parsed = JSON.parse(jsonStr);
    expect(parsed.ticket).toBe(ticket);
    expect(parsed.sessionId).toBe(userId);
    expect(parsed.isPersonal).toBe(true);
  });

  it('encodes control message with 6-byte header and JSON body', () => {
    const payload = { test: 'value', num: 42 };
    const frame = encodeControlMessage(WsOpCode.Chat, payload);

    expect(frame[0]).toBe(PROTOCOL_VERSION);
    expect(frame[1]).toBe(WsOpCode.Chat);

    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const payloadLen = view.getUint32(2, false);
    expect(frame.length).toBe(6 + payloadLen);

    const jsonStr = new TextDecoder().decode(frame.subarray(6));
    expect(JSON.parse(jsonStr)).toEqual(payload);
  });

  it('encodes helper messages correctly', () => {
    const chat = encodeChatMessage('hello world');
    expect(chat[1]).toBe(WsOpCode.Chat);

    const hb = encodeHeartbeat();
    expect(hb[1]).toBe(WsOpCode.Heartbeat);

    const resync = encodeResync();
    expect(resync[1]).toBe(WsOpCode.Resync);

    const listener = encodeListenerStatus(true);
    expect(listener[1]).toBe(WsOpCode.ListenerStatus);

    const reaction = encodeReaction('🔥');
    expect(reaction[1]).toBe(WsOpCode.Reaction);
  });
});

describe('frame-decoder', () => {
  it('decodes 32-byte binary audio frame', () => {
    const roomId = '00112233-4455-6677-8899-aabbccddeeff';
    const streamGen = 42;
    const seqNum = 101;
    const flags = AudioFrameFlags.IsInitSegment | AudioFrameFlags.Discontinuity;
    const payload = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]); // dummy ftyp

    // Build raw frame matching server layout
    const buf = new Uint8Array(32 + payload.length);
    buf[0] = PROTOCOL_VERSION;
    buf[1] = WsOpCode.Audio;
    buf[2] = flags;
    buf[3] = 0x00;
    uuidToBytes(roomId, buf, 4);

    const view = new DataView(buf.buffer);
    view.setUint32(20, streamGen, false);
    view.setUint32(24, seqNum, false);
    view.setUint32(28, payload.length, false);
    buf.set(payload, 32);

    const decoded = decodeAudioFrame(buf);
    expect(decoded).not.toBeNull();
    if (!decoded) return;

    expect(decoded.version).toBe(PROTOCOL_VERSION);
    expect(decoded.opCode).toBe(WsOpCode.Audio);
    expect(decoded.flags).toBe(flags);
    expect(decoded.isInitSegment).toBe(true);
    expect(decoded.isMediaFragment).toBe(false);
    expect(decoded.isDiscontinuity).toBe(true);
    expect(decoded.roomId).toBe(roomId);
    expect(decoded.streamGeneration).toBe(streamGen);
    expect(decoded.sequenceNumber).toBe(seqNum);
    expect(decoded.payloadLength).toBe(payload.length);
    expect(Array.from(decoded.payload)).toEqual(Array.from(payload));
  });

  it('rejects audio frame if header is less than 32 bytes', () => {
    const shortBuf = new Uint8Array(31);
    shortBuf[0] = PROTOCOL_VERSION;
    shortBuf[1] = WsOpCode.Audio;
    expect(decodeAudioFrame(shortBuf)).toBeNull();
  });

  it('rejects audio frame with wrong version or opcode', () => {
    const buf = new Uint8Array(32);
    buf[0] = 0x99;
    buf[1] = WsOpCode.Audio;
    expect(decodeAudioFrame(buf)).toBeNull();

    buf[0] = PROTOCOL_VERSION;
    buf[1] = WsOpCode.Chat;
    expect(decodeAudioFrame(buf)).toBeNull();
  });

  it('decodes control envelope', () => {
    const payload = { event: 'room:joined', data: { roomId: 'abc', userId: 'xyz' } };
    const encoded = encodeControlMessage(WsOpCode.System, payload);

    const decoded = decodeControlEnvelope<typeof payload>(encoded);
    expect(decoded).not.toBeNull();
    if (!decoded) return;

    expect(decoded.version).toBe(PROTOCOL_VERSION);
    expect(decoded.opCode).toBe(WsOpCode.System);
    expect(decoded.payload).toEqual(payload);
  });

  it('routes correctly in parseIncomingFrame', () => {
    const chatMsg = encodeChatMessage('test');
    const parsedControl = parseIncomingFrame(chatMsg);
    expect(parsedControl?.type).toBe('control');

    const audioBuf = new Uint8Array(32);
    audioBuf[0] = PROTOCOL_VERSION;
    audioBuf[1] = WsOpCode.Audio;
    const parsedAudio = parseIncomingFrame(audioBuf);
    expect(parsedAudio?.type).toBe('audio');
  });

  it('encodes PingMeasure and estimates server clock offset from RTT median', () => {
    const pingFrame = encodePingMeasure(1700000000000, 3);
    const decoded = decodeControlEnvelope<{ timestamp: number; clientSentAt: number; seq: number }>(
      pingFrame,
    );
    expect(decoded?.opCode).toBe(WsOpCode.PingMeasure);
    expect(decoded?.payload).toEqual({
      timestamp: 1700000000000,
      clientSentAt: 1700000000000,
      seq: 3,
    });

    const socket = new RoomSocket();
    const nowSpy = vi.spyOn(Date, 'now');

    // Simulate 3 samples where server clock is +500ms ahead of client clock
    nowSpy.mockReturnValue(1000020); // t3 = 1000020, t0 = 1000000 -> rtt=20, midpoint=1000010, offset=+500
    (socket as any).handlePingMeasurePayload({
      clientSentAt: 1000000,
      serverTimestampMs: 1000510,
      seq: 1,
    });

    nowSpy.mockReturnValue(1001040); // rtt=40, midpoint=1001020, offset=+500
    (socket as any).handlePingMeasurePayload({
      clientSentAt: 1001000,
      serverTimestampMs: 1001520,
      seq: 2,
    });

    nowSpy.mockReturnValue(1002200); // noisy spike rtt=200
    (socket as any).handlePingMeasurePayload({
      clientSentAt: 1002000,
      serverTimestampMs: 1002650,
      seq: 3,
    });

    const sync = socket.getClockSync();
    expect(sync.sampleCount).toBe(3);
    expect(sync.clockOffsetMs).toBe(500);
    expect(sync.rttMs).toBe(20);
    nowSpy.mockReturnValue(2000000);
    expect(socket.getServerNowMs()).toBe(2000500);
    nowSpy.mockRestore();
  });
});
