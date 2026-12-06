import type { WebSocket } from 'ws';

/**
 * WebSocket Protocol Version & OpCodes
 * Milestone 3 — Binary Rooms Protocol
 */
export const PROTOCOL_VERSION = 0x01;

export enum WsOpCode {
  AuthHandshake = 0x00,
  Audio = 0x01,
  Chat = 0x02,
  System = 0x03,
  Heartbeat = 0x04,
  Resync = 0x05,
  ListenerStatus = 0x06,
  Reaction = 0x07,
  PingMeasure = 0x08,
  ResyncWait = 0x09,
}

export enum AudioFrameFlags {
  None = 0x00,
  IsInitSegment = 0x01,
  IsMediaFragment = 0x02,
  Discontinuity = 0x04,
}

export enum WsCloseCode {
  Normal = 1000,
  Unauthorized = 4001,
  ProtocolError = 4002,
  HeartbeatTimeout = 4003,
  RoomNotFound = 4004,
  Banned = 4005,
  DuplicateSession = 4006,
  JoinedOtherRoom = 4007,
  BufferOverflow = 4008,
  MessageTooBig = 4009,
}

export enum WsEvent {
  RoomJoined = 'room:joined',
  RoomEnded = 'room:ended',
  MemberRemoved = 'room:member_removed',
  MembersUpdated = 'room:members_updated',
  PlaybackState = 'room:playback_state',
  StreamReady = 'room:stream_ready',
  HostDisconnected = 'room:host_disconnected',
  HostReconnected = 'room:host_reconnected',
  HostChanged = 'room:host_changed',
  UserJoined = 'room:user_joined',
  UserLeft = 'room:user_left',
  ResyncRequired = 'room:resync_required',
  JoinRequestPending = 'room:join_request_pending',
  JoinRequestResolved = 'room:join_request_resolved',
  Error = 'room:error',
}

export interface WsClientData {
  userId?: string;
  roomId?: string;
  connectionId: string;
  isAuthenticated: boolean;
  audioCallback?: (chunk: Buffer) => void;
  synced: boolean;
  isResyncing: boolean;
  streamGeneration?: number;
  lastHeartbeat: number;
  clientIp: string;
  isPersonal?: boolean;
}

export interface AuthenticatedWsClient extends WebSocket {
  data: WsClientData;
}

/**
 * 32-Byte Binary Audio Frame Header Layout:
 * [Version: 1B][OpCode: 1B][Flags: 1B][Reserved: 1B]
 * [RoomId UUID: 16B]
 * [StreamGeneration: 4B uint32 BE]
 * [SequenceNumber: 4B uint32 BE]
 * [PayloadLength: 4B uint32 BE]
 */
export function buildBinaryAudioFrame(
  roomId: string,
  streamGeneration: number,
  sequenceNumber: number,
  flags: AudioFrameFlags,
  payload: Buffer,
): Buffer {
  const header = Buffer.alloc(32);
  header[0] = PROTOCOL_VERSION;
  header[1] = WsOpCode.Audio;
  header[2] = flags;
  header[3] = 0x00; // Reserved

  // Parse UUID to 16 bytes (strip hyphens and read hex)
  const hex = roomId.replace(/-/g, '');
  if (hex.length === 32) {
    Buffer.from(hex, 'hex').copy(header, 4);
  }

  header.writeUInt32BE(streamGeneration, 20);
  header.writeUInt32BE(sequenceNumber, 24);
  header.writeUInt32BE(payload.length, 28);

  return Buffer.concat([header, payload]);
}

/**
 * Control / System Message Envelope (6-Byte Header):
 * [Version: 1B][OpCode: 1B][PayloadLength: 4B uint32 BE][JSON UTF-8 string]
 */
export function buildControlMessage(opcode: WsOpCode, payload: object): Buffer {
  const jsonStr = JSON.stringify(payload);
  const jsonBuf = Buffer.from(jsonStr, 'utf8');
  const header = Buffer.alloc(6);
  header[0] = PROTOCOL_VERSION;
  header[1] = opcode;
  header.writeUInt32BE(jsonBuf.length, 2);
  return Buffer.concat([header, jsonBuf]);
}

/**
 * Parses binary AuthHandshake payload (OpCode 0x00):
 * [Version: 1B][OpCode: 1B][PayloadLength: 2B uint16 BE][JSON UTF-8]
 * Supports both Collaborative Room (`roomId`) and Personal Listening (`sessionId` / `isPersonal`).
 */
export function parseAuthHandshake(
  buf: Buffer,
): { ticket: string; roomId: string; isPersonal?: boolean; sessionId?: string } | null {
  if (buf.length < 4 || buf.length > 4100) return null;
  if (buf[0] !== PROTOCOL_VERSION || buf[1] !== WsOpCode.AuthHandshake) return null;
  const len = buf.readUInt16BE(2);
  if (buf.length !== 4 + len) return null;

  try {
    const jsonStr = buf.subarray(4, 4 + len).toString('utf8');
    const parsed = JSON.parse(jsonStr);
    if (typeof parsed.ticket !== 'string') return null;
    if (!/^[0-9a-f]{64}$/i.test(parsed.ticket)) return null;

    const targetId = parsed.sessionId || parsed.roomId;
    if (typeof targetId !== 'string') return null;
    if (!/^[0-9a-f-]{36}$/i.test(targetId)) return null;

    const isPersonal = Boolean(parsed.isPersonal || parsed.sessionId);
    return {
      ticket: parsed.ticket,
      roomId: targetId,
      sessionId: parsed.sessionId,
      isPersonal,
    };
  } catch {
    return null;
  }
}
