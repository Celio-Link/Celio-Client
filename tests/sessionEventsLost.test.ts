import { test, expect } from "vitest";
import { PlayerSessionService } from "../src/services/playersession.service.js";
import { SocketIOService } from "../src/services/socketIO.service";
import { LinkStatus } from '../src/shared/linkExchange/common';
import { firstValueFrom, timeout } from 'rxjs';
import { v4 as uuidv4 } from 'uuid';

/**
 * Loses the first event with the given name, like an event emitted into a dead connection.
 */
class EventLosingWebSocketService extends SocketIOService {

  constructor(lostEvent: string) {
    super();
    const socket: any = this.socket;
    const onevent = socket.onevent.bind(socket);
    let eventLost = false;
    socket.onevent = (packet: any) => {
      if (!eventLost && packet.data[0] === lostEvent) {
        eventLost = true;
        console.warn("Losing event: " + lostEvent);
        return;
      }
      onevent(packet);
    };
  }
}

test("Lost partyReady is delivered again", async () => {
  const websocketService = new EventLosingWebSocketService("partyReady");
  const playerSessionService = new PlayerSessionService(websocketService);
  await websocketService.connect();
  const sessionInfo = await playerSessionService.createSession(2);
  const partnerJoined = firstValueFrom(playerSessionService.partnerEvents$.pipe(timeout(4000)));

  const websocketServiceJoin = new SocketIOService();
  const playerSessionServiceJoin = new PlayerSessionService(websocketServiceJoin);
  await websocketServiceJoin.connect();
  await playerSessionServiceJoin.enterSession(sessionInfo.id);

  // partyReady carries no value: arriving within the timeout is the check
  await partnerJoined;
});

test("Lost sessionClose is delivered again", async () => {
  const websocketService = new EventLosingWebSocketService("sessionClose");
  const playerSessionService = new PlayerSessionService(websocketService);
  await websocketService.connect();
  const sessionInfo = await playerSessionService.createSession(2);
  const sessionClosed = firstValueFrom(playerSessionService.sessionClose$.pipe(timeout(4000)));

  const websocketServiceJoin = new SocketIOService();
  const playerSessionServiceJoin = new PlayerSessionService(websocketServiceJoin);
  await websocketServiceJoin.connect();
  await playerSessionServiceJoin.enterSession(sessionInfo.id);

  // The session starts once every player received the handshake, so leaving now closes it for the partner
  await websocketService.emitWithRetry('deviceStatus', {uuid: uuidv4(), linkStatus: LinkStatus.HandshakeReceived});
  await websocketServiceJoin.emitWithRetry('deviceStatus', {uuid: uuidv4(), linkStatus: LinkStatus.HandshakeReceived});
  await new Promise(resolve => setTimeout(resolve, 200));
  playerSessionServiceJoin.leaveSession();

  await sessionClosed;
});
