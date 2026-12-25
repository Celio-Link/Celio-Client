import { Command, DataArray, LinkStatus } from '../../shared/linkExchange/common';
import { LinkDeviceBase } from './linkDeviceConnection';
import {firmwareAtLeast, LinkDeviceUtils, MIN_FIRMWARE} from '../../shared/linkDeviceUtils';
import {DeviceType} from '../linkdevice.service';

const STATUS_ENDPOINT = 1;
const DATA_ENDPOINT = 2;
const ENDPOINT_BUFFER_SIZE = 64;

export const USB_OPTIONS: USBDeviceRequestOptions = {
  filters: [
    { vendorId: 0x2fe3, productId: 0x0100 },
    { vendorId: 0x2fe3, productId: 0x00a },
    { vendorId: 0x8086, productId: 0xf8a1 },
    // Firmware 3.0.0 and newer
    { vendorId: 0x1209, productId: 0xb011 },
  ],
};


export class UsbLinkDevice extends LinkDeviceBase {
  private connected = true;

  override type(): DeviceType {
    return DeviceType.Gba;
  }

  static async open(device: USBDevice): Promise<UsbLinkDevice> {
    let usbLinkDevice: UsbLinkDevice;

    try {
      await device.open();
      await device.selectConfiguration(1);
      await device.claimInterface(0);
    } catch (error) {
      await device.close().catch(() => undefined);
      throw error;
    }

    usbLinkDevice = new UsbLinkDevice(device);

    const version = await LinkDeviceUtils.getFirmwareVersion(usbLinkDevice)
      ?? await LinkDeviceUtils.getFirmwareVersion(usbLinkDevice);

    if (!version || !firmwareAtLeast(version, MIN_FIRMWARE)) {
      let error = new Error();
      const min = `v${MIN_FIRMWARE.major}.${MIN_FIRMWARE.minor}.${MIN_FIRMWARE.patch}`;
      const have = version ? `firmware v${version.major}.${version.minor}.${version.patch}` : 'an older firmware';
      error.message = `This adapter runs ${have}. Update it to ${min} or newer, then connect again.`;
      console.error(error);
      throw error;
    }

    return usbLinkDevice
  }

  private constructor(private readonly device: USBDevice) {
    super();
    navigator.usb.addEventListener('disconnect', this.onUnplug);
    this.readStatus();
    this.readData();
  }

  // Only this device: another player's GB-Link (or any other USB device) may be unplugged
  private readonly onUnplug = (event: USBConnectionEvent) => {
    if (event.device !== this.device) return;
    console.log('USB device disconnected:', event.device);
    this.closed();
  };

  isConnected(): boolean {
    return this.connected;
  }

  //FIXME We currently have only data as size 51 bytes, but this still sucks/smells so bad
  private readData(): void {
    this.device.transferIn(DATA_ENDPOINT, ENDPOINT_BUFFER_SIZE).then(result => {
      if (result.data) this.emitData(new Uint8Array(result.data.buffer, result.data.byteOffset, result.data.byteLength));
      if (this.connected) this.readData();
    }, (err: Error) => console.log(err));
  }

  private readStatus(): void {
    this.device.transferIn(STATUS_ENDPOINT, ENDPOINT_BUFFER_SIZE).then(result => {
      if (result.data?.byteLength == 2) {
        this.statusSubject.next(result.data.getUint16(0, true) as LinkStatus);
        if (this.connected) this.readStatus();
      }
    }, (err: Error) => console.log(err));
  }

  async sendData(data: DataArray): Promise<boolean> {
    try {
      await this.device.transferOut(DATA_ENDPOINT, new Uint8Array(data));
      return true;
    } catch (error) {
      console.log(error);
      return false;
    }
  }

  async sendDataRaw(data: Uint8Array): Promise<boolean> {
    if (data.length > ENDPOINT_BUFFER_SIZE) return false;
    try {
      await this.device.transferOut(DATA_ENDPOINT, data);
      return true;
    } catch (error) {
      console.error('Error when sending raw data to device: ' + JSON.stringify(error));
      return false;
    }
  }

  async sendCommand(command: Command): Promise<boolean> {
    try {
      const result = await this.device.transferOut(STATUS_ENDPOINT, command.serialize());
      if (result.status != 'ok') console.log('Send Command to device result :' + JSON.stringify(result));
      return true;
    } catch (error) {
      console.error(error);
      return false;
    }
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    await this.device.close();
    this.closed();
  }

  private closed(): void {
    this.connected = false;
    navigator.usb.removeEventListener('disconnect', this.onUnplug);
    this.disconnectSubject.next();
  }
}
