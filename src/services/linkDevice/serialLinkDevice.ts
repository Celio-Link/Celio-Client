import { Command, DataArray, LinkStatus } from '../../shared/linkExchange/common';
import { LinkDeviceBase } from './linkDeviceConnection';

export const SERIAL_OPTIONS: SerialPortRequestOptions = {
  filters: [{ usbVendorId: 0x2fe3 }, { usbVendorId: 0x1209, usbProductId: 0xb011 }],
};

// SerialLayer frame format (GBLink firmware):
//   | 0x47 0x42 | channel:1 | len:2 LE | payload[len] |
//     sync 'GB'   0=cmd,1=data,2=status
const SYNC_0 = 0x47;
const SYNC_1 = 0x42;
const CH_CMD = 0x00;
const CH_DATA = 0x01;
const CH_STATUS = 0x02;
const MAX_PAYLOAD = 64;

/** Where the parser is in a frame. */
enum RxState {
  Sync1,
  Sync2,
  Channel,
  LenLo,
  LenHi,
  Payload,
}

/** A GB-Link over Web Serial, where WebUSB is missing: commands, data and statuses share one stream in frames. */
export class SerialLinkDevice extends LinkDeviceBase {
  private connected = true;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;

  // Framing parser state
  private rxState = RxState.Sync1;
  private rxChannel = 0;
  private rxLen = 0;
  private rxBuf: Uint8Array | null = null;
  private rxPos = 0;

  /** Opens a port from navigator.serial.requestPort. */
  static async open(port: SerialPort): Promise<SerialLinkDevice> {
    await port.open({ baudRate: 115200 });
    try {
      return new SerialLinkDevice(port);
    } catch (error) {
      await port.close().catch(() => undefined);
      throw error;
    }
  }

  private constructor(private readonly port: SerialPort) {
    super();
    this.writer = port.writable!.getWriter();
    this.reader = port.readable!.getReader();
    this.runReadLoop();
  }

  isConnected(): boolean {
    return this.connected;
  }

  private async runReadLoop(): Promise<void> {
    try {
      while (this.connected) {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        for (let i = 0; i < value.length; i++) this.feedByte(value[i]);
      }
    } catch (e) {
      console.log('Serial read loop error:', e);
    } finally {
      // Still connected: the stream ended without disconnect(), so the port was unplugged
      if (this.connected) {
        this.connected = false;
        // Closed, so the port doesn't count as in use once it's plugged in again
        await this.release();
        this.disconnectSubject.next();
      }
    }
  }

  private feedByte(b: number): void {
    switch (this.rxState) {
      case RxState.Sync1:
        if (b === SYNC_0) this.rxState = RxState.Sync2;
        break;
      case RxState.Sync2:
        if (b === SYNC_1) this.rxState = RxState.Channel;
        else if (b === SYNC_0) this.rxState = RxState.Sync2;
        else this.rxState = RxState.Sync1;
        break;
      case RxState.Channel:
        this.rxChannel = b;
        this.rxState = RxState.LenLo;
        break;
      case RxState.LenLo:
        this.rxLen = b;
        this.rxState = RxState.LenHi;
        break;
      case RxState.LenHi:
        this.rxLen |= b << 8;
        if (this.rxLen > MAX_PAYLOAD) { this.rxState = RxState.Sync1; break; }
        this.rxPos = 0;
        this.rxBuf = new Uint8Array(this.rxLen);
        if (this.rxLen === 0) {
          this.dispatchFrame();
          this.rxState = RxState.Sync1;
        } else {
          this.rxState = RxState.Payload;
        }
        break;
      case RxState.Payload:
        this.rxBuf![this.rxPos++] = b;
        if (this.rxPos >= this.rxLen) {
          this.dispatchFrame();
          this.rxState = RxState.Sync1;
        }
        break;
    }
  }

  private dispatchFrame(): void {
    if (!this.rxBuf) return;
    if (this.rxChannel === CH_DATA) {
      this.emitData(this.rxBuf);
    } else if (this.rxChannel === CH_STATUS && this.rxBuf.byteLength === 2) {
      this.statusSubject.next((this.rxBuf[0] | (this.rxBuf[1] << 8)) as LinkStatus);
    }
  }

  private async writeFrame(channel: number, payload: Uint8Array): Promise<boolean> {
    if (!this.connected || payload.length > MAX_PAYLOAD) return false;
    const frame = new Uint8Array(5 + payload.length);
    frame[0] = SYNC_0;
    frame[1] = SYNC_1;
    frame[2] = channel;
    frame[3] = payload.length & 0xFF;
    frame[4] = (payload.length >> 8) & 0xFF;
    frame.set(payload, 5);
    try {
      await this.writer.write(frame);
      return true;
    } catch (e) {
      console.error('Serial write failed:', e);
      return false;
    }
  }

  sendData(data: DataArray): Promise<boolean> {
    return this.writeFrame(CH_DATA, new Uint8Array(data));
  }

  sendDataRaw(data: Uint8Array): Promise<boolean> {
    return this.writeFrame(CH_DATA, data);
  }

  sendCommand(command: Command): Promise<boolean> {
    return this.writeFrame(CH_CMD, command.serialize());
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    // First, so the read loop's end isn't taken for an unplug
    this.connected = false;
    try { await this.reader.cancel(); } catch (_) {}
    await this.release();
  }

  private async release(): Promise<void> {
    try { this.reader.releaseLock(); } catch (_) {}
    try { this.writer.releaseLock(); } catch (_) {}
    try { await this.port.close(); } catch (_) {}
  }
}
