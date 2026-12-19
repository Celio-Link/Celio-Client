import { Injectable } from '@angular/core';
import { LinkDeviceConnection } from './linkDevice/linkDeviceConnection';
import { USB_OPTIONS, UsbLinkDevice } from './linkDevice/usbLinkDevice';
import { SERIAL_OPTIONS, SerialLinkDevice } from './linkDevice/serialLinkDevice';

/** How the GB-Link is connected: WebUSB, or Web Serial where WebUSB is missing. */
export enum ConnectionMode {
  Usb,
  Serial,
}

export enum ConnectResult {
  Connected,
  Failed,
  InUse,
}

/**
 * The GB-Links, one per player (up to four on the Local page). Like the emulators, a player's
 * GB-Link stays connected when the page changes: Online and Simulator use Player 1's.
 */
@Injectable({ providedIn: 'root' })
export class LinkDeviceService {
  private readonly connections: (LinkDeviceConnection | undefined)[] = [];

  /** The player's connected GB-Link, 0 for Player 1. Undefined while it has none. */
  getConnection(index: number): LinkDeviceConnection | undefined {
    const connection = this.connections[index];
    return connection?.isConnected() ? connection : undefined;
  }

  /** Lets the person pick a GB-Link in the browser's dialog, and opens it for the player. */
  async connect(index: number, mode: ConnectionMode): Promise<ConnectResult> {
    try {
      let connection: LinkDeviceConnection;
      if (mode === ConnectionMode.Usb) {
        const device = await navigator.usb.requestDevice(USB_OPTIONS);
        // Only this page's GB-Links count: only this service opens them
        if (device.opened) return ConnectResult.InUse;
        connection = await UsbLinkDevice.open(device);
      } else {
        const port = await navigator.serial.requestPort(SERIAL_OPTIONS);
        // readable is null while the port is closed
        if (port.readable) return ConnectResult.InUse;
        connection = await SerialLinkDevice.open(port);
      }
      await this.getConnection(index)?.disconnect();
      this.connections[index] = connection;
      return ConnectResult.Connected;
    } catch (err) {
      console.log('Connection to Celio Device failed', err);
      return ConnectResult.Failed;
    }
  }
}
