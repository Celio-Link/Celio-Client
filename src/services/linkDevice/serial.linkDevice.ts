import {Command, DataArray, LinkStatus} from '../../shared/linkExchange/common';
import {LinkDeviceBase} from './linkDeviceConnection';
import {buildGbFrame, GbChannel, GbFrameParser, GbLinkSerialFrame} from './gbLinkSerialFrame';
import {firmwareAtLeast, LinkDeviceUtils, MIN_FIRMWARE} from '../../shared/linkDeviceUtils';
import {DeviceType} from "../linkdevice.service";

export const SERIAL_OPTIONS: SerialPortRequestOptions = {
  filters: [{usbVendorId: 0x2fe3}, {usbVendorId: 0x1209, usbProductId: 0xb011}],
};

const MAX_PAYLOAD = 64;

export class SerialLinkDevice extends LinkDeviceBase {
  private connected = true;
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly writer: WritableStreamDefaultWriter<Uint8Array>;

  private readonly parser = new GbFrameParser(MAX_PAYLOAD);

  override type(): DeviceType {
    return DeviceType.Gba;
  }

  static async open(port: SerialPort): Promise<SerialLinkDevice> {
    await port.open({ baudRate: 115200 });
    let serialLinkDevice: SerialLinkDevice;
    try {
      serialLinkDevice = new SerialLinkDevice(port);
    } catch (error) {
      await port.close().catch(() => undefined);
      throw error;
    }

    const version = await LinkDeviceUtils.getFirmwareVersion(serialLinkDevice)
      ?? await LinkDeviceUtils.getFirmwareVersion(serialLinkDevice);

    if (!version || !firmwareAtLeast(version, MIN_FIRMWARE)) {
      let error = new Error();
      const min = `v${MIN_FIRMWARE.major}.${MIN_FIRMWARE.minor}.${MIN_FIRMWARE.patch}`;
      const have = version ? `firmware v${version.major}.${version.minor}.${version.patch}` : 'an older firmware';
      error.message = `This adapter runs ${have}. Update it to ${min} or newer, then connect again.`;
      throw error;
    }

    return serialLinkDevice;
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
        for (const frame of this.parser.push(value)) this.dispatchFrame(frame);
      }
    } catch (e) {
      console.log('Serial read loop error:', e);
    } finally {
      if (this.connected) {
        this.connected = false;
        await this.release();
      }
    }
  }

  private dispatchFrame({ channel, payload }: GbLinkSerialFrame): void {
    if (channel === GbChannel.Data) {
      this.emitData(payload);
    } else if (channel === GbChannel.Status && payload.byteLength === 2) {
      this.statusSubject.next((payload[0] | (payload[1] << 8)) as LinkStatus);
    }
  }

  private async writeFrame(channel: GbChannel, payload: Uint8Array): Promise<boolean> {
    if (!this.connected || payload.length > MAX_PAYLOAD) return false;
    try {
      await this.writer.write(buildGbFrame(channel, payload));
      return true;
    } catch (e) {
      console.error('Serial write failed:', e);
      return false;
    }
  }

  sendData(data: DataArray): Promise<boolean> {
    return this.writeFrame(GbChannel.Data, new Uint8Array(data));
  }

  sendDataRaw(data: Uint8Array): Promise<boolean> {
    return this.writeFrame(GbChannel.Data, data);
  }

  sendCommand(command: Command): Promise<boolean> {
    return this.writeFrame(GbChannel.Command, command.serialize());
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
    this.disconnectSubject.next();
  }
}
