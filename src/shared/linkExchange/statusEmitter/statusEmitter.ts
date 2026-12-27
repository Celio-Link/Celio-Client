import {Subscription} from 'rxjs';
import {Command, DataArray, LinkStatus} from '../common';
import {LinkDeviceConnection} from '../../../services/linkDevice/linkDeviceConnection';
import {Observable, ReplaySubject, Subject} from 'rxjs';
import {WizardMessage} from '../../../component/panel/deviceSelection/deviceWizard/deviceWizard.abstract';

export class StatusEmitter {

  protected readonly statusSubject = new ReplaySubject<LinkStatus>(1);
  protected readonly dataSubject = new Subject<DataArray>();
  protected readonly message = new Subject<WizardMessage>();

  public data$(): Observable<DataArray> {
    return this.dataSubject.asObservable();
  }

  public status$(): Observable<LinkStatus> {
    return this.statusSubject.asObservable();
  }

  public message$(): Observable<WizardMessage> {
    return this.message.asObservable();
  }

  private subscriptions = new Subscription();

  constructor(private linkDeviceConnection: LinkDeviceConnection) {
    this.subscriptions.add(
      this.linkDeviceConnection
        .statusEvents$
        .subscribe((status) => {
          console.log('status', LinkStatus[status]);
          this.statusSubject.next(status)
        })
    );

    this.subscriptions.add(
      this.linkDeviceConnection
        .dataEvents$
        .subscribe((data) => {
          this.dataSubject.next(data)
        })
    );
  }

  receiveCommand(command: Command): Promise<boolean>  {
    return this.linkDeviceConnection.sendCommand(command);
  }

  receiveData(data: DataArray): Promise<boolean>  {
    return this.linkDeviceConnection.sendData(data)
  }

  destroy(): void {
    this.subscriptions.unsubscribe();
  }
}
