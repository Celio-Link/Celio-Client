// GB-Link frame: 'G' 'B' | channel:1 | length:2 LE | payload
const SYNC_0 = 0x47;
const SYNC_1 = 0x42;

export enum GbChannel {
  Command = 0,
  Data = 1,
  Status = 2,
}

export interface GbLinkSerialFrame {
  channel: GbChannel;
  payload: Uint8Array;
}

enum ParseState {
  Sync1,
  Sync2,
  Channel,
  LenLo,
  LenHi,
  Payload,
}

export function buildGbFrame(channel: GbChannel, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(5 + payload.length);
  frame[0] = SYNC_0;
  frame[1] = SYNC_1;
  frame[2] = channel;
  frame[3] = payload.length & 0xff;
  frame[4] = (payload.length >> 8) & 0xff;
  frame.set(payload, 5);
  return frame;
}

/** Incremental parser; input need not be frame-aligned. */
export class GbFrameParser {
  private state = ParseState.Sync1;
  private channel = 0;
  private length = 0;
  private buffer = new Uint8Array(0);
  private seen = 0;

  constructor(private readonly maxPayload = 512) {}

  push(bytes: Uint8Array): GbLinkSerialFrame[] {
    const frames: GbLinkSerialFrame[] = [];
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      switch (this.state) {
        case ParseState.Sync1:
          if (b === SYNC_0) this.state = ParseState.Sync2;
          break;
        case ParseState.Sync2:
          this.state = b === SYNC_1 ? ParseState.Channel : b === SYNC_0 ? ParseState.Sync2 : ParseState.Sync1;
          break;
        case ParseState.Channel:
          this.channel = b;
          this.state = ParseState.LenLo;
          break;
        case ParseState.LenLo:
          this.length = b;
          this.state = ParseState.LenHi;
          break;
        case ParseState.LenHi:
          this.length |= b << 8;
          if (this.length > this.maxPayload) {
            this.state = ParseState.Sync1;
            break;
          }
          this.buffer = new Uint8Array(this.length);
          this.seen = 0;
          if (this.length === 0) {
            frames.push({ channel: this.channel, payload: this.buffer });
            this.state = ParseState.Sync1;
          } else {
            this.state = ParseState.Payload;
          }
          break;
        case ParseState.Payload:
          this.buffer[this.seen++] = b;
          if (this.seen >= this.length) {
            frames.push({ channel: this.channel, payload: this.buffer });
            this.state = ParseState.Sync1;
          }
          break;
      }
    }
    return frames;
  }
}
