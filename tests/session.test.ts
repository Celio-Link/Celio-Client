import { test, expect } from "vitest";
import { filter, firstValueFrom, map, take, timeout, toArray } from 'rxjs';
import { PlayerSessionService, ErrorType, PlayerState } from "../src/services/playersession.service.js";
import { SocketIOService } from "../src/services/socketIO.service";
import { LinkStatus } from '../src/shared/linkExchange/common';
import { v4 as uuidv4 } from 'uuid';

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function connectPlayer() {
  const websocketService = new SocketIOService();
  const playerSessionService = new PlayerSessionService(websocketService);
  await websocketService.connect();
  return { websocketService, playerSessionService };
}

// The next state the server reports for this slot
function nextStateOf(playerSessionService: PlayerSessionService, slot: number, wait = 4000) {
  return firstValueFrom(playerSessionService.playerUpdate$.pipe(
    filter(update => update.slot === slot),
    map(update => update.state),
    timeout(wait)));
}

test("Create Session", async () => {
  const { playerSessionService } = await connectPlayer();

  const sessionInfo = await playerSessionService.createSession(2);

  expect(sessionInfo.slot).toEqual(0);
  expect(sessionInfo.currentPlayers).toEqual(1);
  expect(sessionInfo.currentStates[0]).toEqual(PlayerState.Connected);
  expect(sessionInfo.currentStates[1]).toEqual(PlayerState.WaitForPlayer);
});

test("Join Session", async () => {
  const creator = await connectPlayer();
  const sessionInfo = await creator.playerSessionService.createSession(2);
  expect(sessionInfo.currentPlayers).toEqual(1);

  const joiner = await connectPlayer();
  const joinInfo = await joiner.playerSessionService.enterSession(sessionInfo.id);

  expect(joinInfo.id).toEqual(sessionInfo.id);
  expect(joinInfo.slot).toEqual(1);
  expect(joinInfo.currentPlayers).toEqual(2);
  expect(joinInfo.currentStates.slice(0, 2)).toEqual([PlayerState.Connected, PlayerState.Connected]);
});

test("Partner Join Event", async () => {
  const creator = await connectPlayer();
  const sessionInfo = await creator.playerSessionService.createSession(2);

  // partyReady comes once the session is full
  const partyReady = firstValueFrom(creator.playerSessionService.partnerEvents$.pipe(timeout(4000)));

  const joiner = await connectPlayer();
  expect((await joiner.playerSessionService.enterSession(sessionInfo.id)).currentPlayers).toEqual(2);

  await partyReady;
});

test("Partner Leave Event", async () => {
  const creator = await connectPlayer();
  const sessionInfo = await creator.playerSessionService.createSession(2);

  const joiner = await connectPlayer();
  const joinInfo = await joiner.playerSessionService.enterSession(sessionInfo.id);

  const partnerState = nextStateOf(creator.playerSessionService, joinInfo.slot);
  joiner.playerSessionService.leaveSession();

  expect(await partnerState).toEqual(PlayerState.Disconnected);
});

test("Partner Rejoin Session", async () => {
  const creator = await connectPlayer();
  const sessionInfo = await creator.playerSessionService.createSession(2);
  const joiner = await connectPlayer();

  // partyReady for each time the session is full, the leave in between
  const partyReadyTwice = firstValueFrom(creator.playerSessionService.partnerEvents$.pipe(take(2), toArray(), timeout(4000)));

  const joinInfo = await joiner.playerSessionService.enterSession(sessionInfo.id);
  expect(joinInfo.currentPlayers).toEqual(2);

  const partnerLeft = nextStateOf(creator.playerSessionService, joinInfo.slot);
  joiner.playerSessionService.leaveSession();
  expect(await partnerLeft).toEqual(PlayerState.Disconnected);

  // The freed slot is taken again
  const rejoinInfo = await joiner.playerSessionService.enterSession(sessionInfo.id);
  expect(rejoinInfo.slot).toEqual(joinInfo.slot);
  expect(rejoinInfo.currentPlayers).toEqual(2);

  expect((await partyReadyTwice).length).toEqual(2);
});

test("Both Parties Leave", async () => {
  const creator = await connectPlayer();
  const sessionInfo = await creator.playerSessionService.createSession(2);
  const joiner = await connectPlayer();
  await joiner.playerSessionService.enterSession(sessionInfo.id);

  joiner.playerSessionService.leaveSession();
  await delay(200);
  creator.playerSessionService.leaveSession();
  await delay(200);

  // The empty session is gone
  await expect(joiner.playerSessionService.enterSession(sessionInfo.id)).rejects.toEqual(ErrorType.NotFound);
});

test("Partner Disconnect Event", { timeout: 9000 }, async () => {
  const creator = await connectPlayer();
  const sessionInfo = await creator.playerSessionService.createSession(2);
  const joiner = await connectPlayer();
  const joinInfo = await joiner.playerSessionService.enterSession(sessionInfo.id);

  // The server waits 5 s for a reconnect before the partner counts as gone
  const partnerState = nextStateOf(creator.playerSessionService, joinInfo.slot, 8000);
  joiner.websocketService.disconnect();

  expect(await partnerState).toEqual(PlayerState.Disconnected);
});

test("Only the partner gets sessionClose when a player leaves a started session", async () => {
  const creator = await connectPlayer();
  const sessionInfo = await creator.playerSessionService.createSession(2);

  const leaver = await connectPlayer();
  await leaver.playerSessionService.enterSession(sessionInfo.id);

  let partnerClosed = false;
  let leaverClosed = false;
  creator.playerSessionService.sessionClose$.subscribe(() => partnerClosed = true);
  leaver.playerSessionService.sessionClose$.subscribe(() => leaverClosed = true);

  // The session starts once every player received the handshake, so leaving now closes it for the partner
  await creator.websocketService.emitWithRetry('deviceStatus', { uuid: uuidv4(), linkStatus: LinkStatus.HandshakeReceived });
  await leaver.websocketService.emitWithRetry('deviceStatus', { uuid: uuidv4(), linkStatus: LinkStatus.HandshakeReceived });
  await delay(200);
  leaver.playerSessionService.leaveSession();
  await delay(500);

  expect(partnerClosed).toEqual(true);
  expect(leaverClosed).toEqual(false);
});
