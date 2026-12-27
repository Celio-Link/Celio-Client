import {ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, output, signal} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {filter, firstValueFrom, take, timeout} from 'rxjs';
import {AbstractDeviceWizard, WizardMessage} from '../deviceWizard.abstract';
import {ConnectResult, DeviceType, LinkDeviceService} from '../../../../../services/linkdevice.service';
import {BoardOpenError, ROOM_NAMES, SwitchLinkDevice, SwitchRole} from '../../../../../services/linkDevice/switch.linkDevice';
import {Activity} from '../../../../../services/linkDevice/switch/translator';
import {StatusEmitter} from '../../../../../shared/linkExchange/statusEmitter/statusEmitter';
import {LinkDeviceUtils} from '../../../../../shared/linkDeviceUtils';
import {ToastService, ToastType} from '../../../../../services/toast.service';
import {PickListDirective} from '../../../../pickList/pickList.directive';

// 'activity': choose what to do, 'connecting': the port is chosen and the board answers, 'connected': the board is ours
enum SwitchPhase {
  Activity = 'activity',
  Connecting = 'connecting',
  Connected = 'connected',
}

interface ActivityOption {
  activity: Activity;
  label: string;
}

// The board restarts after every Switch session, and a new session may be asked for while it does
/** Tries of link mode: a restart can still catch the first one, before its banner arrives. */
const SESSION_ATTEMPTS = 3;
/** Before another try: long enough for a restarting board's banner to arrive. */
const RETRY_DELAY_MS = 1500;
/** At most this long for the board to be back: a restart takes a few seconds. */
const RESTART_TIMEOUT_MS = 10000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const ACTIVITIES: ActivityOption[] = [
  { activity: Activity.Trade, label: 'Trade' },
  { activity: Activity.BattleSingle, label: 'Single battle' },
  { activity: Activity.BattleDouble, label: 'Double battle' },
];

/**
 * Connects a Nintendo Switch through the GB-Link ESP32 LDN board. The activity is asked for first, whichever
 * role the Switch gets: as the parent the Switch leads a group the page joins, as the child it joins the page's
 * group, and in both a Switch or a game in another room ends the link. Picking it opens the browser's port list.
 */
@Component({
  selector: 'celio-switch-wizard',
  imports: [PickListDirective],
  templateUrl: './switchWizard.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 flex-col' },
})
export class SwitchWizardComponent implements AbstractDeviceWizard, OnInit {
  readonly player = input(0);
  readonly message = output<WizardMessage>();
  readonly deviceReady = output<StatusEmitter>();
  readonly cancel = output<void>();
  readonly disconnected = output<void>();

  private readonly linkDeviceService = inject(LinkDeviceService);
  private readonly toastService = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly SwitchPhase = SwitchPhase;
  protected readonly activities = ACTIVITIES;
  protected readonly phase = signal<SwitchPhase>(SwitchPhase.Activity);
  protected readonly cursor = signal<Activity>(ACTIVITIES[0].activity);
  /** The room of the connected board, for the picture. */
  protected readonly room = signal<string | null>(null);

  // The connection whose events this wizard follows
  private watched: SwitchLinkDevice | undefined;
  // A session being set up, not yet handed over: the wizard destroys it if it isn't
  private pending: StatusEmitter | undefined;
  private lastProgress = '';
  // Outputs can't emit any more once the wizard is gone
  private destroyed = false;

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.pending?.destroy();
      this.pending = undefined;
    });
  }

  private get connection(): SwitchLinkDevice | undefined {
    const connection = this.linkDeviceService.getConnection(this.player());
    return connection instanceof SwitchLinkDevice ? connection : undefined;
  }

  ngOnInit(): void {
    const connection = this.connection;
    if (connection) {
      // The board stayed connected: it keeps the activity it was connected for
      this.onConnected(connection);
    } else {
      this.message.emit({ text: 'What do you want to do with the Switch?', arrow: true });
    }
  }

  /** Picks the activity and opens the browser's port list: runs from the click, which the list needs. */
  protected choose(activity: Activity): void {
    if (this.phase() !== SwitchPhase.Activity) return;
    this.phase.set(SwitchPhase.Connecting);
    this.message.emit({ text: 'Connecting to the board', waiting: true });

    this.linkDeviceService.connect(this.player(), DeviceType.Switch, activity)
      .then(result => {
        if (this.destroyed) return;
        if (result === ConnectResult.InUse) {
          this.toastService.show('This board is already in use on this page.', ToastType.Error, 4000);
          this.backToActivity();
          return;
        }
        this.onConnected(this.connection!);
      })
      .catch(error => {
        if (this.destroyed) return;
        // Closing the port list isn't an error
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
          this.toastService.show(String(error?.message ?? error), ToastType.Error, 5000);
          if (error instanceof BoardOpenError && error.detail) console.error(error.message, error.detail);
          else console.error(error);
        }
        this.backToActivity();
      });
  }

  protected disconnect(): void {
    this.connection?.disconnect();
  }

  renewSession(): void {
    const connection = this.connection;
    if (!connection || this.pending) return;
    this.startSession(connection, SESSION_ATTEMPTS);
  }

  /**
   * Hands over a StatusEmitter whose link mode runs. The board restarts after every Switch session and refuses
   * commands until it is back: link mode is enabled once it is, and tried again if a restart caught it.
   */
  private startSession(connection: SwitchLinkDevice, attempts: number): void {
    const statusEmitter = (this.pending = new StatusEmitter(connection));
    this.message.emit({ text: 'Starting link mode', waiting: true });

    this.boardBack(connection)
      .then(() => LinkDeviceUtils.tryEnableLinkMode(statusEmitter))
      .then(() => {
        if (this.pending !== statusEmitter) return;
        this.pending = undefined;
        this.deviceReady.emit(statusEmitter);
        this.lastProgress = '';
        this.showProgress(connection);
      })
      .catch(async error => {
        if (this.pending !== statusEmitter) return;
        statusEmitter.destroy();
        if (attempts > 1 && connection.isConnected()) {
          console.warn(`Link mode didn't start, trying again: ${error?.message ?? error}`);
          await sleep(RETRY_DELAY_MS);
          // The wizard closed meanwhile (it destroyed the emitter), or the board went away
          if (this.pending !== statusEmitter || connection !== this.connection) return;
          this.startSession(connection, attempts - 1);
          return;
        }
        this.pending = undefined;
        console.error(error);
        this.toastService.show(String(error?.message ?? error), ToastType.Error, 4000);
        // The board is let go, not left open on the host port: its disconnect event tells the controller
        LinkDeviceUtils.sendCancel(statusEmitter)
          .catch(() => { /* the board is gone already */ })
          .finally(() => connection.disconnect());
      });
  }

  /** Resolves once the board takes commands: at once, or when it is back from a restart. */
  private boardBack(connection: SwitchLinkDevice): Promise<unknown> {
    if (!connection.restarting) return Promise.resolve();
    this.message.emit({ text: 'The board restarts after the session', waiting: true });
    return firstValueFrom(connection.changes$.pipe(
      filter(() => !connection.restarting),
      timeout({ first: RESTART_TIMEOUT_MS, with: () => { throw new Error('The board didn\'t come back after its restart.'); } }),
    ));
  }

  private onConnected(connection: SwitchLinkDevice): void {
    this.phase.set(SwitchPhase.Connected);
    this.room.set(ROOM_NAMES[connection.activity] ?? null);

    if (this.watched !== connection) {
      this.watched = connection;
      connection.disconnectEvents$
        .pipe(take(1), takeUntilDestroyed(this.destroyRef))
        .subscribe(() => this.disconnected.emit());
      connection.errors$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(text => this.toastService.show(text, ToastType.Error, 6000));
      connection.changes$
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(() => this.showProgress(connection));
      this.checkKeys(connection);
    }
    this.renewSession();
  }

  // Without the console's keys the board can't read the Switch's wireless
  private checkKeys(connection: SwitchLinkDevice): void {
    connection.keyStatus()
      .then(keys => {
        if (this.destroyed || !keys || keys.complete) return;
        this.toastService.show('The board doesn\'t have your Switch\'s keys yet. It can\'t read the Switch\'s wireless without them.', ToastType.Warning, 8000);
      })
      .catch(() => { /* the board is restarting: it is asked again on the next connect */ });
  }

  /** What the Switch is doing, from the board's changes, once a session runs. */
  private showProgress(connection: SwitchLinkDevice): void {
    if (this.destroyed || this.pending || connection !== this.connection) return;
    const message = progressMessage(connection);
    if (message.text === this.lastProgress) return;
    this.lastProgress = message.text;
    this.message.emit(message);
  }

  private backToActivity(): void {
    this.phase.set(SwitchPhase.Activity);
    this.message.emit({ text: 'What do you want to do with the Switch?', arrow: true });
  }
}

function progressMessage(connection: SwitchLinkDevice): WizardMessage {
  const room = ROOM_NAMES[connection.activity];
  if (connection.sectionOpen) return { text: 'Linked with the Switch.' };
  if (connection.switchReady) return { text: 'The Switch is ready for the other player.' };
  switch (connection.role) {
    case SwitchRole.Parent:
      return { text: `Waiting for the Switch to open a group for the ${room}`, waiting: true };
    case SwitchRole.Child:
      return { text: `Waiting for the Switch to join this page's group for the ${room}`, waiting: true };
    default:
      return { text: `Connected! The Switch links in the ${room}.` };
  }
}
