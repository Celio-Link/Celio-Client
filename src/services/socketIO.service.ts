import { Injectable } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import {BehaviorSubject, firstValueFrom, fromEvent, map, Observable, race, switchMap, take} from 'rxjs';
import { v4 as uuidv4 } from 'uuid';
import { environment } from '../environments/environment';

export interface ServerConfig {
  apiUrl: string;
  sessionIdMin: number;
  sessionIdMax: number;
}

// The first ping opens the connection, the timed ones after it measure the round trip
const WARMUP_TIMEOUT_MS = 2000;
const PING_TIMEOUT_MS = 1000;
const PING_COUNT = 4;

// How long the connection stays open after leaving a session, see disconnectDelayed
const LEAVE_DELAY_MS = 200;

@Injectable({  providedIn: 'root',})
export class SocketIOService {

  private readonly servers: readonly ServerConfig[] = environment.server;
  private readonly clientId: string = uuidv4();


  private readonly sockets = new Map<string, Socket>();
  private readonly active$ = new BehaviorSubject<Socket>(this.socketFor(this.servers[0]));

  // Set while a delayed disconnect is pending
  private closing: Promise<void> | undefined;

  protected get socket(): Socket {
    return this.active$.value;
  }

  public onDisconnect$: Observable<void> = this.fromEvent<void>('disconnect');
  private onConnect$: Observable<void> = this.fromEvent<void>('connect');
  private onConnectError$: Observable<Error> = this.fromEvent<Error>('connect_error');

  /**
   * Create an observable from a socket.io event.
   * @param event - The name of the event to listen for.
   */
  fromEvent<T>(event: string): Observable<T> {
    return this.active$.pipe(switchMap(socket => fromEvent<T>(socket, event)));
  }

  /**
   * Create an observable from a socket.io event with ack.
   * @param event - The name of the event to listen for.s
   */
  fromEventWithAck<T>(event: string): Observable<{ data: T, ack: Function }> {
    return this.active$.pipe(switchMap(socket => new Observable<{ data: T, ack: Function }>((observer) => {
      const handler = (data: T, ack: Function) => observer.next({ data, ack });
      socket.on(event, handler);
      return () => { socket.off(event, handler); };
    })));
  }

  /**
   * Emit an event to the server.
   * @param event - The name of the event to emit.
   * @param args - Optional arguments to pass to the event handler.
   */
  emit(event: string, ...args: any[]) {
    this.socket.emit(event, ...args);
  }

  /**
   * Emit an event to the server with retry logic. Resolves with the ack value of the server.
   * Emits while disconnected are buffered by socket.io and retried after a timeout, so the server
   * must handle duplicates.
   * @param event
   * @param data
   * @param retries
   * @param timeout
   * @param backoff
   */
  emitWithRetry(event: string, data?: any, {
    retries = 5,
    timeout = 1000,
    backoff = 100  // ms added per retry
  } = {}): Promise<unknown> {
    // Retries stay with the server of the first try
    const socket = this.socket;
    return new Promise((resolve, reject) => {
      let attempt = 0;

      const tryEmit = () => {
        attempt++;

        socket.timeout(timeout).emit(event, data, (err: Error | null, ackValue: unknown) => {
          if (!err) {
            resolve(ackValue);
            return;
          }

          if (attempt > retries) {
            reject(new Error("Max retries reached"));
            return;
          }

          setTimeout(tryEmit, backoff * attempt);
        });
      };

      tryEmit();
    });
  }

  /**
   * Connect to a server. Without a session id it is the nearest one by round-trip time, to create a session on.
   * With one it is the server that owns the id, as only that server knows the session.
   * A connection to another server is closed first. Resolves false if the server can't be reached.
   * @param sessionId - The id of the session to join.
   */
  async connect(sessionId?: string): Promise<boolean> {
    await this.closing;
    const server = sessionId === undefined ? await this.nearestServer() : this.serverForSession(sessionId);
    if (!server) return false;

    const socket = this.socketFor(server);
    if (socket !== this.socket) {
      // Disconnect while the old socket is still active, so onDisconnect$ subscribers hear it
      this.disconnect();
      this.active$.next(socket);
    }
    if (socket.connected) return true;

    const success$ = this.onConnect$.pipe(
      take(1),
      map(() => true)
    );

    const error$ = this.onConnectError$.pipe(
      take(1),
      map(() => false)
    );

    const connected = firstValueFrom(race(success$, error$));
    socket.connect();
    return connected;
  }

  /**
   * Disconnect from the server. Diconnecting a not-connected socket will do nothing.
   * A pending delayed disconnect isn't brought forward.
   */
  disconnect() {
    if (this.closing) return;
    if (this.socket.connected) {
      this.socket.disconnect();
    }
  }

  /**
   * Disconnect a moment after the last message, connect waits for it. The server drops a message that arrives together
   * with the disconnect: without sessionLeft it keeps the player in the session for another 5 s.
   */
  disconnectDelayed(): void {
    this.closing ??= new Promise<void>(resolve => setTimeout(resolve, LEAVE_DELAY_MS)).then(() => {
      this.closing = undefined;
      this.disconnect();
    });
  }

  /** The server whose range holds this session id, undefined for an id no server creates. */
  serverForSession(sessionId: string): ServerConfig | undefined {
    const id = Number(sessionId);
    if (!Number.isInteger(id)) return undefined;
    return this.servers.find(server => id >= server.sessionIdMin && id <= server.sessionIdMax);
  }

  /**
   * The server with the shortest round trip, probed in parallel. With a single server there is nothing to compare.
   * If no server answers, the first one: connecting to it then reports the error.
   */
  async nearestServer(): Promise<ServerConfig> {
    if (this.servers.length === 1) return this.servers[0];

    const times = await Promise.all(this.servers.map(server => this.probe(server.apiUrl)));
    console.log('Server round trips: ' + this.servers.map((server, i) => `${server.apiUrl} ${Math.round(times[i])} ms`).join(', '));
    const nearest = times.indexOf(Math.min(...times));
    return Number.isFinite(times[nearest]) ? this.servers[nearest] : this.servers[0];
  }

  /**
   * The server's round trip: the shortest of a few GET /ping over one kept-alive connection. A first ping before
   * them opens that connection and pays DNS, TCP and TLS, which mostly end at the nearest edge proxy and would hide
   * the distance to the server. Each timed ping goes all the way to the server and back.
   * Infinity if the server doesn't answer, e.g. one without /ping.
   */
  private async probe(apiUrl: string): Promise<number> {
    const url = pingUrl(apiUrl);
    try {
      await ping(url, WARMUP_TIMEOUT_MS);
      let shortest = Infinity;
      for (let i = 0; i < PING_COUNT; i++) {
        const start = performance.now();
        try {
          await ping(url, PING_TIMEOUT_MS);
        } catch {
          // A lost ping counts as nothing, the others still decide
          continue;
        }
        shortest = Math.min(shortest, performance.now() - start);
      }
      return shortest;
    } catch {
      return Infinity;
    }
  }

  private socketFor(server: ServerConfig): Socket {
    let socket = this.sockets.get(server.apiUrl);
    if (!socket) {
      socket = io(server.apiUrl, {
        transports: ["websocket"],
        autoConnect: false,
        // A socket of its own per server, socket.io would otherwise share one connection per host
        forceNew: true,
        reconnectionAttempts: 10,
        reconnectionDelay: 100,
        reconnectionDelayMax: 1000,
        timeout: 2000
      });
      socket.auth = { clientId: this.clientId, protocolVersion: 1 };
      this.sockets.set(server.apiUrl, socket);
    }
    return socket;
  }
}

/** The server's ping endpoint, on the HTTP side of its socket URL: ws → http, wss → https. */
function pingUrl(apiUrl: string): string {
  return apiUrl.replace(/^ws/, 'http').replace(/\/+$/, '') + '/ping';
}

// One GET /ping; throws if the server doesn't answer 204 in time
async function ping(url: string, timeoutMs: number): Promise<void> {
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(`Ping to ${url} answered ${response.status}`);
}
