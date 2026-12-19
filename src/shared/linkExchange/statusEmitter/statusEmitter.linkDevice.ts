import {StatusEmitterAbstract} from './statusEmitter.abstract';
import {Subscription} from 'rxjs';
import {Command, DataArray, LinkStatus} from '../common';
import {LinkDeviceConnection} from '../../../services/linkDevice/linkDeviceConnection';

export class StatusEmitterLinkDevice extends StatusEmitterAbstract {

  private subscriptions = new Subscription();

  constructor(private linkDeviceService: LinkDeviceConnection) {
    super();
    this.subscriptions.add(
      this.linkDeviceService
        .statusEvents$
        .subscribe((status) => {
          console.log('status', LinkStatus[status]);
          this.statusSubject.next(status)
        })
    );

    this.subscriptions.add(
      this.linkDeviceService
        .dataEvents$
        .subscribe((data) => {
          this.dataSubject.next(data)
        })
    );

  }

  receiveCommand(command: Command): Promise<boolean>  {
    return this.linkDeviceService.sendCommand(command);
  }

  receiveData(data: DataArray): Promise<boolean>  {
    return this.linkDeviceService.sendData(data)
  }

  destroy(): void {
    this.subscriptions.unsubscribe();
  }

  override disconnect(): Promise<void> {
    return Promise.resolve();
  }

  start(): Promise<boolean> {
    return Promise.resolve(true);
  }
}
