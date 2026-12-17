import {Injectable} from '@angular/core';
import {Subject, Subscription} from 'rxjs';
import {Result} from 'true-myth';

import {SocketIOService} from './socketIO.service';

export enum ErrorType {
  NotFound = "Session not found",
  AlreadyExists = "Already Exists"
}

export enum PlayerState {
  Empty,
  WaitForPlayer,
  Connected,
  WaitForHandshake,
  HandshakeReceived,
  LinkConnected,
  Reconnecting,
  Disconnected
}

export interface PlayerUpdate {
  uuid: string;
  slot: number;
  state: PlayerState;
}

export interface SessionState {
  id: string;
  slot: number;
  currentPlayers: number;
  currentStates: PlayerState[];
}

@Injectable({  providedIn: 'root' })
export class PlayerSessionService {

  private reviveResult<T, E>(raw: any): Result<T, E> {
    if (raw && raw.variant === "Ok") return Result.ok(raw.value as T);
    if (raw && raw.variant === "Err") return Result.err(raw.error as E);
    throw new Error("Not a valid Result");
  }

  private inSession: boolean = false;
  private partnerEventSubject =  new Subject<void>();
  public partnerEvents$ = this.partnerEventSubject.asObservable();

  private playerUpdateSubject =  new Subject<PlayerUpdate>();
  public playerUpdate$ = this.playerUpdateSubject.asObservable();

  private sessionCloseSubject =  new Subject<void>();
  public sessionClose$ = this.sessionCloseSubject.asObservable();

  private socketEventHandlers: Record<string, (data?: any) => void> = {

    partyReady: () => {
      this.partnerEventSubject.next();
    },

    playerStateChanged: (data: PlayerUpdate) => {
      this.playerUpdateSubject.next(data)
    },

    sessionClose: () => {
      this.inSession = false;
      this.sessionCloseSubject.next();
    }
  }

  private subscriptions = new Subscription();
  private receivedEvents = new Set<string>();

  constructor( private websocketService: SocketIOService ) {
    Object.entries(this.socketEventHandlers).forEach(([event, handler]) => {
      const sub = this.websocketService.fromEventWithAck<{ uuid?: string }>(event).subscribe(({data, ack}) => {
        if (typeof ack === 'function') ack(true);
        if (data?.uuid) {
          if (this.receivedEvents.has(data.uuid)) return;
          this.receivedEvents.add(data.uuid);
        }
        handler(data);
      });
      this.subscriptions.add(sub);
    });

    websocketService.onDisconnect$.subscribe(() => {this.inSession = false;})
  }

  ngOnDestroy() {
    this.subscriptions.unsubscribe();
  }

  createSession(playerNumber: number) {
    let eventString = "sessionCreate";
    return this.sendSessionRequest(eventString, playerNumber)
  }

  enterSession(sessionId: string): Promise<SessionState> {
    let eventString = "sessionJoin";
    return this.sendSessionRequest(eventString, sessionId);
  }

  private sendSessionRequest(event: string, args: string | number | undefined = undefined): Promise<SessionState> {
    return new Promise((resolve, reject) => {
      this.websocketService.emit(event, args, (raw: any) => {
        const result: Result<SessionState, ErrorType> = this.reviveResult(raw)
        if (result.isOk) {
          this.inSession = true;
          resolve(result.value);
        } else {
          reject(result.error);
        }
      });
    });
  }


  /**
   * Leave the current session. Leaving without being in a session will do nothing.
   */
  leaveSession() {
    if (this.inSession) {
      this.inSession = false;
      this.websocketService.emit("sessionLeft");
    }
  }
}
