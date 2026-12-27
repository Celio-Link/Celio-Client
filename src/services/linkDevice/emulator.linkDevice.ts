import {Subscription} from 'rxjs';
import {LinkDeviceBase} from './linkDeviceConnection';
import {Command, DataArray} from '../../shared/linkExchange/common';
import {DeviceType} from '../linkdevice.service';
import {LinkAdapter} from '../../emulator/link/linkAdapter';

/**
 * The in-browser emulator's link adapter as a link device. The adapter is the GB-Link's firmware and
 * lives as long as the emulator core; this connection only lives from connect until disconnect, and
 * a later connect wraps the same adapter again.
 */
export class EmulatorLinkDevice extends LinkDeviceBase {
  private readonly subscriptions = new Subscription();

  constructor(private readonly adapter: LinkAdapter) {
    super();
    this.subscriptions.add(adapter.status$.subscribe(status => this.statusSubject.next(status)));
    this.subscriptions.add(adapter.data$.subscribe(data => this.dataSubject.next(data)));
  }

  override type(): DeviceType {
    return DeviceType.Browser;
  }

  sendCommand(command: Command): Promise<boolean> {
    return Promise.resolve(this.adapter.command(command));
  }

  sendData(data: DataArray): Promise<boolean> {
    this.adapter.receive(data);
    return Promise.resolve(true);
  }

  // The adapter takes no raw data
  sendDataRaw(_data: Uint8Array): Promise<boolean> {
    return Promise.resolve(false);
  }

  // Ends the link mode, not the adapter: it belongs to the emulator core
  disconnect(): Promise<void> {
    this.adapter.stop();
    this.subscriptions.unsubscribe();
    this.disconnectSubject.next();
    return Promise.resolve();
  }
}
