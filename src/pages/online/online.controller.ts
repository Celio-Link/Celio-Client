import {DestroyRef, inject, Injectable, OnDestroy, signal} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LinkExchangeSession } from '../../shared/linkExchange/linkExchangeSession';
import { PlayerSessionService, PlayerState, PlayerUpdate, SessionState } from '../../services/playersession.service';
import { SocketIOService } from '../../services/socketIO.service';
import {ToastService, ToastType} from '../../services/toast.service';
import { OnlineStep, onlineStepIndex } from './online-panel.component';
import { OnlinePlayer } from './online-player-panel.component';
import {CommandEmitterSocketIO} from '../../shared/linkExchange/commandEmitter/commandEmitter.socketIO';
import {filter, Subject, take} from 'rxjs';
import {StatusEmitter} from '../../shared/linkExchange/statusEmitter/statusEmitter';

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 4;

function emptyPlayers(): OnlinePlayer[] {
  return Array.from({ length: MAX_PLAYERS }, (_, slot) => ({
    slot,
    state: signal(PlayerState.Empty),
    isYou: false,
  }));
}

@Injectable()
export class OnlineController implements OnDestroy {
  private readonly playerSessionService = inject(PlayerSessionService);
  private readonly socket = inject(SocketIOService);
  private readonly toastService = inject(ToastService);

  readonly sessionId = signal<string | null>(null);

  readonly players = signal<OnlinePlayer[]>(emptyPlayers());

  readonly step = signal<OnlineStep>(OnlineStep.ConnectDevice);

  // The request on its way: from the click until the server has answered
  readonly starting = signal<'create' | 'join' | null>(null);

  private linkSession: LinkExchangeSession | undefined = undefined;
  private statusEmitter: StatusEmitter | undefined = undefined;

  private readonly renewSessionSubject = new Subject<void>();
  readonly renewSession$ = this.renewSessionSubject.asObservable();

  constructor() {
    // After leaving, the connection stays open for a moment: what still arrives is about the old session
    const inSession = () => this.starting() !== null || this.sessionId() !== null;

    this.playerSessionService.partnerEvents$
      .pipe(filter(inSession), takeUntilDestroyed())
      .subscribe(() => { this.step.set(OnlineStep.Start); }
    );

    this.playerSessionService.sessionClose$
      .pipe(filter(inSession), takeUntilDestroyed())
      .subscribe(() => {
        this.toastService.show('Session has ended', ToastType.Info);
        this.endSession();
        this.renewDevice();
      });

    this.playerSessionService.playerUpdate$
      .pipe(filter(inSession), takeUntilDestroyed())
      .subscribe(({ slot, state }: PlayerUpdate) => {
        this.players()[slot].state.set(state);
      });
  }

  ngOnDestroy(): void {
    this.statusEmitter?.destroy();
    this.leaveSession();
  }

  selectDevice(statusEmitter: StatusEmitter): void {
    this.statusEmitter = statusEmitter;
    this.step.set(OnlineStep.Session);
  }

  async disconnectDevice(): Promise<void> {
    this.statusEmitter?.destroy();
    this.leaveSession();
    this.players.set(emptyPlayers());
    this.step.set(OnlineStep.ConnectDevice);

  }

  createSession(players: number): void {
    if (players > MAX_PLAYERS) players = MAX_PLAYERS;
    if (players < MIN_PLAYERS) players = MIN_PLAYERS;
    // A new session goes to the nearest server
    this.startSession(() => this.playerSessionService.createSession(players));
  }

  joinSession(id: string): void {
    if (!id) return;
    // Only the server that created the session knows it
    this.startSession(() => this.playerSessionService.enterSession(id), id);
  }

  setLinkSession(linkSession: LinkExchangeSession) {
    this.linkSession?.destroy();
    this.linkSession = linkSession;
  }

  leaveSession(): void {
    this.playerSessionService.leaveSession();
    // FIXME: The delay is only a guess. Let the server ack sessionLeft and disconnect once the ack (or a timeout) is in.
    // Without it, a lost sessionLeft makes the next session fail with "Session already exists" for 5 s.
    this.socket.disconnectDelayed();
    this.endSession();
  }

  /** Leaves the session with the device still connected, to create or join another one. */
  leave(): void {
    this.leaveSession();
    this.renewDevice();
  }

  copySessionId(): void {
    const id = this.sessionId();
    if (!id) return;
    navigator.clipboard.writeText(id);
    this.toastService.show('Session Id copied', ToastType.Info, 1800);
  }

  /** Connects to the server of the session to join, or without one to the nearest, then sends the request. */
  private async startSession(sessionRequest: () => Promise<SessionState>, sessionId?: string): Promise<void> {
    if (this.starting()) return;
    if (sessionId !== undefined && !this.socket.serverForSession(sessionId)) {
      this.toastService.show('There is no session with this id', ToastType.Error, 4000);
      return;
    }

    this.starting.set(sessionId === undefined ? 'create' : 'join');
    const connected = await this.socket.connect(sessionId);
    // The device or the page has gone in the meantime
    if (!this.starting()) {
      this.socket.disconnect();
      return;
    }
    if (!connected) {
      this.starting.set(null);
      this.toastService.show('Could not connect to Server', ToastType.Error, 4000);
      console.error('Could not connect to Server');
      return;
    }

    try {
      const session = await sessionRequest();

      // Unless the party is complete already
      if (this.step() === OnlineStep.Session) this.step.set(OnlineStep.Waiting);
      this.sessionId.set(session.id);
      console.log(JSON.stringify(session));
      this.players.set(
        Array.from({ length: MAX_PLAYERS }, (_, slot) => ({
          slot,
          state: signal(session.currentStates[slot] ?? PlayerState.Empty),
          isYou: slot === session.slot,
        })),
      );
      this.setLinkSession(new LinkExchangeSession(new CommandEmitterSocketIO(this.socket), this.statusEmitter!));
    } catch (error) {
      this.toastService.show(String(error), ToastType.Error, 4000);
      console.error(error);
      this.socket.disconnect();
      this.step.set(OnlineStep.Session);
    } finally {
      this.starting.set(null);
    }
  }

  private endSession(): void {
    this.socket.disconnect();
    this.linkSession?.destroy();
    this.linkSession = undefined;
    this.starting.set(null);
    this.sessionId.set(null);
    this.players.set(emptyPlayers());
    this.step.set(OnlineStep.ConnectDevice);
  }

  private renewDevice(): void {
    this.statusEmitter?.destroy();
    this.statusEmitter = undefined;
    this.renewSessionSubject.next();
  }
}
