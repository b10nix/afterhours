/**
 * Binary Frame Encoder
 * Worker 3 Owned: Realtime Protocol & Binary Framing
 */

import { PROTOCOL_VERSION, WsEvent, WsOpCode } from '../types/ws.types';

const textEncoder = new TextEncoder();

/**
 * Converts standard UUID string into 16 raw bytes
 */
export function uuidToBytes(uuid: string, target?: Uint8Array, offset = 0): Uint8Array {
  const clean = uuid.replace(/-/g, '');
  const out = target || new Uint8Array(16);
  if (clean.length === 32) {
    for (let i = 0; i < 16; i++) {
      out[offset + i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    }
  }
  return out;
}

/**
 * Encodes OpCode 0x00 AuthHandshake:
 * [Version: 1B (0x01)][OpCode: 1B (0x00)][PayloadLength: 2B uint16 BE][JSON UTF-8]
 * Body: { "ticket": "<64-hex>", "roomId": "<room-uuid>" }
 * Or Personal Session: { "ticket": "<64-hex>", "sessionId": "<user-uuid>", "isPersonal": true }
 */
export function encodeAuthHandshake(
  ticket: string,
  roomId: string,
  isPersonal = false,
): Uint8Array {
  const payload = isPersonal
    ? { ticket, sessionId: roomId, isPersonal: true }
    : { ticket, roomId };
  const jsonStr = JSON.stringify(payload);
  const jsonBytes = textEncoder.encode(jsonStr);
  const payloadLength = jsonBytes.length;

  const buffer = new Uint8Array(4 + payloadLength);
  const view = new DataView(buffer.buffer);

  buffer[0] = PROTOCOL_VERSION;
  buffer[1] = WsOpCode.AuthHandshake;
  view.setUint16(2, payloadLength, false); // uint16 BE
  buffer.set(jsonBytes, 4);

  return buffer;
}

/**
 * Encodes standard 6-byte control envelope (OpCodes 0x02..0x09):
 * [Version: 1B (0x01)][OpCode: 1B][PayloadLength: 4B uint32 BE][JSON UTF-8]
 */
export function encodeControlMessage(opCode: WsOpCode, payload: object): Uint8Array {
  const jsonStr = JSON.stringify(payload);
  const jsonBytes = textEncoder.encode(jsonStr);
  const payloadLength = jsonBytes.length;

  const buffer = new Uint8Array(6 + payloadLength);
  const view = new DataView(buffer.buffer);

  buffer[0] = PROTOCOL_VERSION;
  buffer[1] = opCode;
  view.setUint32(2, payloadLength, false); // uint32 BE
  buffer.set(jsonBytes, 6);

  return buffer;
}

/**
 * Encodes OpCode 0x02 Chat message
 */
export function encodeChatMessage(message: string): Uint8Array {
  return encodeControlMessage(WsOpCode.Chat, { message });
}

/**
 * Encodes OpCode 0x04 Heartbeat ping
 */
export function encodeHeartbeat(): Uint8Array {
  return encodeControlMessage(WsOpCode.Heartbeat, { t: Date.now() });
}

/**
 * Encodes OpCode 0x05 Resync request
 */
export function encodeResync(): Uint8Array {
  return encodeControlMessage(WsOpCode.Resync, {});
}

/**
 * Encodes OpCode 0x06 ListenerStatus ({ listening: boolean })
 */
export function encodeListenerStatus(listening: boolean): Uint8Array {
  return encodeControlMessage(WsOpCode.ListenerStatus, { listening });
}

/**
 * Encodes OpCode 0x07 Reaction ({ emoji: string })
 */
export function encodeReaction(emoji: string): Uint8Array {
  return encodeControlMessage(WsOpCode.Reaction, { emoji });
}

/**
 * Encodes OpCode 0x08 PingMeasure
 */
export function encodePingMeasure(timestamp = Date.now(), seq?: number): Uint8Array {
  return encodeControlMessage(WsOpCode.PingMeasure, {
    timestamp,
    clientSentAt: timestamp,
    ...(seq !== undefined ? { seq } : {}),
  });
}

/**
 * Encodes OpCode 0x03 System StreamReady event
 */
export function encodeStreamReady(
  roomId: string,
  transitionId: string,
  generation: number,
): Uint8Array {
  return encodeControlMessage(WsOpCode.System, {
    event: WsEvent.StreamReady,
    data: {
      roomId,
      transitionId,
      generation,
      clientReadyAtMs: Date.now(),
    },
  });
}
