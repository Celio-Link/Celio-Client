import { Observable, Subscription } from 'rxjs';
import { BlenderLinkDevice } from '../../services/linkDevice/blender.linkDevice';
import { LinkDeviceUtils } from '../linkDeviceUtils';
import { CancelCommand, LinkStatus } from '../linkExchange/common';
import { LocalLinkSession } from '../linkExchange/localLinkSession';
import { StatusEmitter } from '../linkExchange/statusEmitter/statusEmitter';
import { BlenderEvent, BlenderPhase } from './blenderPlayer';

// The end of the last session on a game's device: the next one waits for its Cancel
const endings = new WeakMap<StatusEmitter, Promise<void>>();

/**
 * A Berry Blender between a game and one to three simulated players, linked like two devices on the Local page.
 * The game is seat 0: it leads, and its player confirms the link-up. The simulated
 * players follow in the order of their devices.
 */
export class BlenderSession {
  private readonly emitters: StatusEmitter[];
  readonly events$: Observable<BlenderEvent>;

  // Closed when the link ends
  private run: Subscription | null = null;
  private started: Promise<void> = Promise.resolve();
  private enabling: Promise<unknown> = Promise.resolve();

  /**
   * game: the real or emulated game's device. It stays the caller's: it is never destroyed here.
   * players: the simulated players' devices, new ones for every session.
   */
  constructor(
    private readonly game: StatusEmitter,
    private readonly players: readonly BlenderLinkDevice[],
  ) {
    this.emitters = players.map((player) => new StatusEmitter(player));
    this.events$ = this.last.partner.events$;
  }

  get phase(): BlenderPhase {
    return this.last.partner.phase;
  }

  // The players all see the same. The last one gets everything after the others, so what it tells
  // is true for all of them.
  private get last(): BlenderLinkDevice {
    return this.players[this.players.length - 1];
  }

  /**
   * Links the game with the simulated players. Rejects if link mode can't be enabled. A stop() in the
   * meantime is no failure: then it resolves without a link.
   */
  start(): Promise<void> {
    if (!this.run) {
      this.run = new Subscription();
      this.started = this.connect(this.run);
    }
    return this.started;
  }

  /** Ends the link and leaves the game's device ready for another session. */
  stop(): Promise<void> {
    if (this.run) {
      this.run.unsubscribe();
      this.run = null;
      endings.set(this.game, this.disconnect(endings.get(this.game), this.enabling));
    }
    return endings.get(this.game) ?? Promise.resolve();
  }

  introFinished(): void {
    this.players.forEach((player) => player.partner.introFinished());
  }

  /** A perfect press. seat: a simulated player's, from 1. */
  press(seat: number): void {
    this.players[seat - 1].partner.press();
  }

  private async connect(run: Subscription): Promise<void> {
    await endings.get(this.game);
    if (run.closed) return;
    const devices = [this.game, ...this.emitters];
    // The session first: it answers the statuses enabling link mode brings, like the player settings
    const link = new LocalLinkSession(devices, false);
    run.add(() => link.destroy());
    // The link doesn't tell the others when a device leaves it. The replayed status from before it
    // changes nothing: the players aren't linked yet.
    run.add(this.game.status$().subscribe((status) => this.onGameStatus(status)));
    run.add(() => this.players.forEach((player) => player.partner.linkClosed()));

    const enabling = Promise.allSettled(
      devices.map((device) => LinkDeviceUtils.tryEnableLinkMode(device)),
    );
    this.enabling = enabling;
    const failed = (await enabling).find((result) => result.status === 'rejected');
    if (!failed || run.closed) return;
    await this.stop();
    throw failed.reason;
  }

  // Enabling link mode can't be broken off: a Cancel before it is done wouldn't last
  private async disconnect(
    earlier: Promise<void> | undefined,
    enabling: Promise<unknown>,
  ): Promise<void> {
    await earlier;
    await enabling;
    await Promise.allSettled(
      [this.game, ...this.emitters].map((device) => device.receiveCommand(new CancelCommand())),
    );
  }

  private onGameStatus(status: LinkStatus): void {
    if (status === LinkStatus.LinkReconnecting || status === LinkStatus.LinkClosed) {
      this.players.forEach((player) => player.gameLeft());
    }
  }
}
