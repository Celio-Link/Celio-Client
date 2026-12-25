import {computed, DestroyRef, inject, Injectable, OnDestroy, OnInit, signal, WritableSignal} from '@angular/core';
import { Subscription } from 'rxjs';
import { LocalLinkSession } from '../../shared/linkExchange/localLinkSession';
import { LinkDeviceUtils } from '../../shared/linkDeviceUtils';
import {ToastService, ToastType} from '../../services/toast.service';
import {StatusEmitter} from '../../shared/linkExchange/statusEmitter/statusEmitter';

export const LOCAL_SEATS = 4;
// A link needs at least two players
const MIN_PLAYERS = 2;

// One of the four device connections of this computer
export interface LocalSeat {
  index: number;
  device: WritableSignal<StatusEmitter | null>;
}

// 'idle': no link, 'starting': link mode is being enabled on the devices, 'linked': the games can link
export enum LocalLinkState {
  Idle = 'idle',
  Starting = 'starting',
  Linked = 'linked',
}

/**
 * The devices of the four players and the link between them. Start links the connected players' devices
 * in a LocalLinkSession, in player order (Player 1's game leads), without a server.
 */
@Injectable()
export class LocalController implements OnDestroy {
  private readonly toastService = inject(ToastService);

  readonly seats: readonly LocalSeat[] = Array.from({ length: LOCAL_SEATS }, (_, index) => ({
    index,
    device: signal<StatusEmitter | null>(null),
  }));

  readonly linkState = signal<LocalLinkState>(LocalLinkState.Idle);

  readonly connectedCount = computed(() => this.seats.filter((seat) => seat.device()).length);

  readonly canStart = computed(() => this.linkState() === LocalLinkState.Idle && this.connectedCount() >= MIN_PLAYERS);

  private session: LocalLinkSession | null = null;
  // The devices of the running link
  private linkedDevices: StatusEmitter[] = [];
  private sessionClosed: Subscription | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.endLink();
      for (const seat of this.seats) seat.device()?.destroy();
    });
  }

  ngOnDestroy(): void {
    this.linkedDevices.forEach((device) => {device.destroy()})
  }

  /**
   * Players connect in order: a player can connect once the one before has a device. A player that has
   * a device stays active when one before disconnects, so their connection isn't cut off.
   */
  isActive(seat: LocalSeat): boolean {
    return seat.index === 0 || !!seat.device() || !!this.seats[seat.index - 1].device();
  }

  selectDevice(seat: LocalSeat, statusEmitter: StatusEmitter): void {
    seat.device.set(statusEmitter);
  }

  async disconnectDevice(seat: LocalSeat): Promise<void> {
    const statusEmitter = seat.device();
    // The link can't go on without one of its players
    if (statusEmitter && this.linkedDevices.includes(statusEmitter)) {
      this.endLink();
      this.toastService.show(`Player ${seat.index + 1} disconnected: the link has ended`, ToastType.Info);
    }
    seat.device.set(null);
    statusEmitter?.destroy();
  }

  /** Links the connected players' devices. Players who connect later aren't part of this link. */
  async startLink(): Promise<void> {
    if (!this.canStart()) return;
    const devices = this.seats.map((seat) => seat.device()).filter((device) => device !== null);
    // The session first: it answers the statuses enabling link mode brings, like the player settings
    const session = new LocalLinkSession(devices, false);
    this.session = session;
    this.linkedDevices = devices;
    this.sessionClosed = session.closed$.subscribe(() => {
      this.toastService.show('Every game left the link', ToastType.Info);
      this.endLink();
    });
    this.linkState.set(LocalLinkState.Starting);
    try {
      await Promise.all(devices.map((device) => LinkDeviceUtils.tryEnableLinkMode(device)));
      if (this.session === session) this.linkState.set(LocalLinkState.Linked);
    } catch (error) {
      if (this.session !== session) return;
      this.toastService.show(String((error as Error)?.message ?? error), ToastType.Error, 4000);
      this.endLink();
    }
  }

  /** Ends the link; the devices stay connected to their players. */
  private endLink(): void {
    this.sessionClosed?.unsubscribe();
    this.sessionClosed = null;
    this.session?.destroy();
    this.session = null;
    this.linkedDevices = [];
    this.linkState.set(LocalLinkState.Idle);
  }
}
