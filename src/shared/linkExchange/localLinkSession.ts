import {Observable, Subject, Subscription} from 'rxjs';
import {ConnectLinkCommand, LinkStatus, PlayerSettingsCommand, StartHandshakeCommand} from './common';
import {StatusEmitterAbstract} from './statusEmitter/statusEmitter.abstract';

/**
 * A link between devices on this page, without a server: what the Celio server does for a session, here for the GBA
 * on a GB-Link and the emulator in the page, or up to four players on the Local page. The seats go by the order the
 * devices are given in; seat 0's game leads. Enable link mode on the devices after making the session: it answers
 * their statuses from then on.
 */
export class LocalLinkSession {
  private readonly statuses: (LinkStatus | null)[];
  private linkConnected = 0;
  private readonly subscriptions = new Subscription();
  private readonly closedSubject = new Subject<void>();
  /** Every device closed its link: the games left the room. */
  readonly closed$: Observable<void> = this.closedSubject.asObservable();

  /**
   * ownsDevices: destroy() destroys the devices too. Pass false where the devices stay connected after the link,
   * e.g. on the Local page, where they belong to the players' panels.
   */
  constructor(private readonly devices: StatusEmitterAbstract[], private readonly ownsDevices = true) {
    this.statuses = devices.map(() => null);
    devices.forEach((device, seat) => {
      // A device replays every status it ever had to a new listener, right away: those are from before this link
      // (enabling link mode, an earlier link) and would answer the wrong moment, so only the ones from now on count
      let past = true;
      this.subscriptions.add(device.status$().subscribe(status => {
        if (!past) this.onStatus(seat, status);
      }));
      past = false;
      this.subscriptions.add(device.data$().subscribe(data => this.others(seat).forEach(other => other.receiveData(data))));
    });
  }

  destroy(): void {
    this.subscriptions.unsubscribe();
    if (this.ownsDevices) this.devices.forEach(device => device.destroy());
  }

  private others(seat: number): StatusEmitterAbstract[] {
    return this.devices.filter((_, i) => i !== seat);
  }

  private onStatus(seat: number, status: LinkStatus): void {
    switch (status) {
      case LinkStatus.AwaitPlayerSettings:
        // The seat joins this link
        this.statuses[seat] = status;
        this.devices[seat].receiveCommand(new PlayerSettingsCommand(this.devices.length, seat));
        break;
      case LinkStatus.HandshakeReceived:
        this.statuses[seat] = status;
        if (this.statuses.every(s => s === LinkStatus.HandshakeReceived)) {
          this.devices.forEach(device => device.receiveCommand(new StartHandshakeCommand()));
        }
        break;
      case LinkStatus.LinkConnected:
        this.statuses[seat] = status;
        // Seat 0 connects first in every link-up, when its game leads: then the others follow it
        if (++this.linkConnected % this.devices.length === 1) {
          this.others(seat).forEach(device => device.receiveCommand(new ConnectLinkCommand()));
        }
        break;
      case LinkStatus.LinkReconnecting:
        this.statuses[seat] = status;
        break;
      case LinkStatus.LinkClosed:
        // Before joining, a close ends the link mode the device had before: enabling link mode cancels it first
        if (this.statuses[seat] === null) break;
        this.statuses[seat] = status;
        if (this.statuses.every(s => s === LinkStatus.LinkClosed)) this.closedSubject.next();
        break;
    }
  }
}
