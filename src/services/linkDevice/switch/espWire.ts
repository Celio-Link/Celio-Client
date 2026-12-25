// Bridge firmware console protocol (docs/SERIAL_PROTOCOL.md). COBS frames terminated by 0x00:
//   version:1 | kind:1 | request:4 LE | session:4 LE | length:2 LE | payload | crc32:4 LE

export enum EspFrameKind {
  /** host -> device, ASCII */
  Command = 1,
  /** device -> host, ASCII, answers a request */
  Response = 2,
  /** device -> host, ASCII, unsolicited */
  Event = 3,
  /** device -> host, whole GB-Link frames for the adapter */
  AdapterOut = 6,
  /** host -> device, a GB-Link frame stream from the adapter */
  AdapterIn = 7,
}

export interface EspFrame {
  kind: EspFrameKind;
  request: number;
  session: number;
  payload: Uint8Array;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function cobsEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let codeAt = 0;
  let code = 1;
  out.push(0);
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0) {
      out[codeAt] = code;
      codeAt = out.length;
      out.push(0);
      code = 1;
    } else {
      out.push(data[i]);
      code++;
      if (code === 0xff) {
        out[codeAt] = code;
        codeAt = out.length;
        out.push(0);
        code = 1;
      }
    }
  }
  out[codeAt] = code;
  return Uint8Array.from(out);
}

export function buildEspFrame(kind: EspFrameKind, request: number, session: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const raw = new Uint8Array(16 + payload.length);
  const view = new DataView(raw.buffer);
  raw[0] = 1;
  raw[1] = kind;
  view.setUint32(2, request >>> 0, true);
  view.setUint32(6, session >>> 0, true);
  view.setUint16(10, payload.length, true);
  raw.set(payload, 12);
  view.setUint32(12 + payload.length, crc32(raw.subarray(0, 12 + payload.length)), true);
  const encoded = cobsEncode(raw);
  const framed = new Uint8Array(encoded.length + 1);
  framed.set(encoded, 0);
  return framed;
}

/**
 * Splits a byte stream on 0x00 and returns frames that pass all checks. Boot text and torn
 * frames are dropped, as in the firmware.
 */
export class EspFrameDecoder {
  private pending: number[] = [];

  private cobsDecode(data: ArrayLike<number>): Uint8Array | null {
    const out: number[] = [];
    let i = 0;
    while (i < data.length) {
      const code = data[i++];
      if (code === 0 || i + code - 1 > data.length) return null;
      for (let k = 1; k < code; k++) out.push(data[i++]);
      if (code !== 0xff && i < data.length) out.push(0);
    }
    return Uint8Array.from(out);
  }

  push(bytes: Uint8Array): EspFrame[] {
    const frames: EspFrame[] = [];
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] !== 0) {
        if (this.pending.length < 8192) this.pending.push(bytes[i]);
        continue;
      }
      const chunk = this.pending;
      this.pending = [];
      if (chunk.length === 0) continue;
      const raw = this.cobsDecode(chunk);
      if (!raw || raw.length < 16 || raw[0] !== 1) continue;
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const length = view.getUint16(10, true);
      if (raw.length !== length + 16) continue;
      if (view.getUint32(12 + length, true) !== crc32(raw.subarray(0, 12 + length))) continue;
      frames.push({
        kind: raw[1],
        request: view.getUint32(2, true),
        session: view.getUint32(6, true),
        payload: raw.subarray(12, 12 + length),
      });
    }
    return frames;
  }
}
