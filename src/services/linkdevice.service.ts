import { inject, Injectable } from '@angular/core';
import { LinkDeviceConnection } from './linkDevice/linkDeviceConnection';
import { USB_OPTIONS, UsbLinkDevice } from './linkDevice/usb.linkDevice';
import { SERIAL_OPTIONS, SerialLinkDevice } from './linkDevice/serial.linkDevice';
import { SWITCH_SERIAL_OPTIONS, SwitchLinkDevice } from './linkDevice/switch.linkDevice';
import { Activity } from './linkDevice/switch/translator';
import { ToastService, ToastType } from './toast.service';
import {WebsocketLinkDevice} from './linkDevice/websocket.linkDevice';
import {EmulatorLinkDevice} from './linkDevice/emulator.linkDevice';
import {EmulatorService} from './emulator.service';
import {take} from 'rxjs';

export enum DeviceType {
  Gba = 'gba',
  Mgba = 'mgba',
  Browser = 'browser',
  Switch = 'switch',
  /** The simulated player of a game mode: made by the mode, never connected to. */
  Simulated = 'simulated',
}

export enum ConnectResult {
  Connected,
  InUse,
}

@Injectable({ providedIn: 'root' })
export class LinkDeviceService {
  private readonly connections: (LinkDeviceConnection | undefined)[] = [];
  private readonly toastService = inject(ToastService);
  private readonly emulatorService = inject(EmulatorService);

  getConnection(index: number): LinkDeviceConnection | undefined {
    return this.connections[index];
  }

  /**
   * Opens the connection for a specific type
   * @throws {Error} should something go wrong
   */
  async connect(index: number, deviceType: DeviceType, activity?: Activity): Promise<ConnectResult> {

      let connection: LinkDeviceConnection;

      switch(deviceType) {
        case DeviceType.Gba:
          if (navigator.usb !== undefined) {
            const device = await navigator.usb.requestDevice(USB_OPTIONS);
            if (device.opened) return ConnectResult.InUse;
            connection = await UsbLinkDevice.open(device);
          } else {
            const port = await navigator.serial.requestPort(SERIAL_OPTIONS);
            if (port.readable) return ConnectResult.InUse;
            connection = await SerialLinkDevice.open(port);
          }
          break;

        case DeviceType.Mgba:
          connection = await WebsocketLinkDevice.open()
          break;

        case DeviceType.Browser: {
          // The connection index is the emulator player's: up to four on the Local page
          const player = this.emulatorService.player(index);
          if (!(await player.prepare()) || !player.linkAdapter) {
            throw new Error('The emulator didn\'t load. Check your connection and try again.');
          }
          connection = new EmulatorLinkDevice(player.linkAdapter);
          break;
        }

        case DeviceType.Switch:
          let port: SerialPort;
          port = await navigator.serial.requestPort(SWITCH_SERIAL_OPTIONS);
          if (port.readable) return ConnectResult.InUse;
          connection = await SwitchLinkDevice.open(port, activity!);
          break;
      }

      this.connections[index] = connection!;

      this.connections[index].disconnectEvents$.pipe(take(1)).subscribe(() => {
          this.connections[index] = undefined;
      })
      return ConnectResult.Connected;
  }
}
