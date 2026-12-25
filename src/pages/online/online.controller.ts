import {DestroyRef, inject, Injectable, OnDestroy, signal} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LinkExchangeSession } from '../../shared/linkExchange/linkExchangeSession';
import { PlayerSessionService, PlayerState, PlayerUpdate, SessionState } from '../../services/playersession.service';
import { SocketIOService } from '../../services/socketIO.service';
import {ToastService, ToastType} from '../../services/toast.service';
import { OnlineStep, onlineStepIndex } from './online-panel.component';
import { OnlinePlayer } from './online-player-panel.component';
import {CommandEmitterSocketIO} from '../../shared/linkExchange/commandEmitter/commandEmitter.socketIO';
import {take} from 'rxjs';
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

  readonly step = signal<OnlineStep>(OnlineStep.Connect);

  private linkSession: LinkExchangeSession | undefined = undefined;
  private statusEmitter: StatusEmitter | undefined = undefined;

  constructor() {
    this.playerSessionService.partnerEvents$
      .pipe(take(1), takeUntilDestroyed())
      .subscribe(() => { this.step.set(OnlineStep.Start); }
    );

    this.playerSessionService.sessionClose$
      .pipe(takeUntilDestroyed())
      .subscribe(() => {
        this.toastService.show('Session has ended', ToastType.Info);
        this.endSession();
      });

    this.playerSessionService.playerUpdate$
      .pipe(takeUntilDestroyed())
      .subscribe(({ slot, state }: PlayerUpdate) => {
        this.players()[slot].state.set(state);
      });

    inject(DestroyRef).onDestroy(() => this.leaveSession());
  }

  ngOnDestroy(): void {
    this.statusEmitter?.destroy();
  }

  selectDevice(statusEmitter: StatusEmitter): void {
    this.statusEmitter = statusEmitter;
    this.step.set(OnlineStep.Session);
  }

  async disconnectDevice(): Promise<void> {
    const statusEmitter = this.statusEmitter;
    this.leaveSession();
    this.statusEmitter = undefined;
    this.players.set(emptyPlayers());
    this.step.set(OnlineStep.Connect);
    statusEmitter?.destroy();
  }

  createSession(players: number): void {
    if (players > MAX_PLAYERS) players = MAX_PLAYERS;
    if (players < MIN_PLAYERS) players = MIN_PLAYERS;
    this.startSession(() => this.playerSessionService.createSession(players));
  }

  joinSession(id: string): void {
    if (!id) return;
    this.startSession(() => this.playerSessionService.enterSession(id));
  }

  setLinkSession(linkSession: LinkExchangeSession) {
    this.linkSession?.destroy();
    this.linkSession = linkSession;
  }

  leaveSession(): void {
    this.playerSessionService.leaveSession();
    this.endSession();
  }

  copySessionId(): void {
    const id = this.sessionId();
    if (!id) return;
    navigator.clipboard.writeText(id);
    this.toastService.show('Session Id copied', ToastType.Info, 1800);
  }

  private async startSession(sessionRequest: () => Promise<SessionState>): Promise<void> {
    if (!(await this.socket.connect())) {
      this.toastService.show('Could not connect to Server', ToastType.Error, 4000);
      console.error('Could not connect to Server');
      return;
    }

    this.step.set(OnlineStep.Waiting);

    try {
      const session = await sessionRequest();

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
    }
  }

  private endSession(): void {
    this.socket.disconnect();
    this.linkSession?.destroy();
    this.linkSession = undefined;
    this.sessionId.set(null);
    this.players.set(emptyPlayers());
    if (onlineStepIndex(this.step()) > onlineStepIndex(OnlineStep.Session)) {
      this.step.set(OnlineStep.Session);
    }
  }
}
