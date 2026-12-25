// Wireless adapter frames exchanged with the board's bridge. The board runs the room and
// decrypts all traffic, so no keys are needed here.
//
// Frame: "RFU1", 4-byte type, 4-byte header (both big-endian), payload. Size is fixed per type.
// Sent as 64-byte GB-Link data frames; the reader resyncs on the magic.

import { buildGbFrame, GbChannel } from '../gbLinkSerialFrame';

const MAGIC = Uint8Array.of(0x52, 0x46, 0x55, 0x31);
const CHUNK = 64;

export enum RfuType {
  /** room offered by the board */
  Broadcast = 0,
  /** join request */
  ConnectReq = 1,
  /** join accepted */
  ConnectAck = 2,
  ConnectNack = 3,
  Disconnect = 4,
  /** frame from the Switch's game */
  HostSend = 5,
  /** frame from this side's game */
  ClientSend = 6,
  ClientAck = 7,
}

export interface RfuFrame {
  type: number;
  header: number;
  frame: Uint8Array;
}

export function b32(b: ArrayLike<number>, o = 0): number {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

export function wb32(b: Uint8Array, o: number, v: number): void {
  b[o] = (v >>> 24) & 0xff;
  b[o + 1] = (v >>> 16) & 0xff;
  b[o + 2] = (v >>> 8) & 0xff;
  b[o + 3] = v & 0xff;
}

export function join(...parts: Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export function frameSize(type: number): number {
  if (type === RfuType.Broadcast) return 36;
  if (type === RfuType.HostSend || type === RfuType.ClientSend) return 104;
  return 16;
}

export function command(type: RfuType, header: number): Uint8Array {
  const frame = new Uint8Array(16);
  frame.set(MAGIC);
  wb32(frame, 4, type);
  wb32(frame, 8, header);
  return frame;
}

/** Payload length goes in the header's top byte. */
export function clientFrame(payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(104);
  frame.set(MAGIC);
  wb32(frame, 4, RfuType.ClientSend);
  wb32(frame, 8, Math.min(payload.length, 92) << 24);
  frame.set(payload.subarray(0, 92), 12);
  return frame;
}

/** Reassembles whole frames from a chunked, possibly padded stream. */
export class RfuFrameReader {
  private buffer: Uint8Array = new Uint8Array(0);

  push(bytes: Uint8Array): RfuFrame[] {
    this.buffer = join(this.buffer, bytes);
    const frames: RfuFrame[] = [];
    let at = 0;
    while (this.buffer.length - at >= 12) {
      if (!startsWithMagic(this.buffer, at)) {
        at++;
        continue;
      }
      const size = frameSize(b32(this.buffer, at + 4));
      if (this.buffer.length - at < size) break;
      frames.push({ type: b32(this.buffer, at + 4), header: b32(this.buffer, at + 8), frame: this.buffer.slice(at, at + size) });
      at += size;
    }
    this.buffer = this.buffer.slice(at);
    if (this.buffer.length > 4096) this.buffer = this.buffer.slice(-256);
    return frames;
  }
}

function startsWithMagic(bytes: Uint8Array, at: number): boolean {
  for (let i = 0; i < 4; i++) if (bytes[at + i] !== MAGIC[i]) return false;
  return true;
}

/**
 * Splits a frame into 64-byte GB-Link data frames. The last piece is padded; the board
 * treats a shorter piece as adapter telemetry.
 */
export function toGbFrames(frame: Uint8Array): Uint8Array {
  const pieces: Uint8Array[] = [];
  for (let at = 0; at < frame.length; at += CHUNK) {
    const piece = new Uint8Array(CHUNK);
    piece.set(frame.subarray(at, at + CHUNK));
    pieces.push(buildGbFrame(GbChannel.Data, piece));
  }
  return join(...pieces);
}
