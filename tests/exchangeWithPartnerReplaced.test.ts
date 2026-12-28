import { test, expect } from "vitest";
import { PlayerSessionService, PlayerState } from "../src/services/playersession.service.js";
import { SocketIOService } from "../src/services/socketIO.service";
import { LinkExchangeSession } from '../src/shared/linkExchange/linkExchangeSession';
import { LinkDeviceServiceMock, DataArray } from "./mocks/service/linkdevice.service.mock";
import { CelioDeviceMock } from './mocks/celioDeviceMock';
import {CommandEmitterSocketIO} from '../src/shared/linkExchange/commandEmitter/commandEmitter.socketIO';
import {StatusEmitter} from '../src/shared/linkExchange/statusEmitter/statusEmitter';
import {filter, firstValueFrom} from 'rxjs';

// A partner leaves before the link started and a different player takes the free spot.
// The state of the player who left must not block the handshake of the new pair.
test("Exchange Data after partner was replaced", {timeout: 10000}, () => new Promise<void>(async done => {

  const successfulExchanges: number = 6
  let numberOfExchanges = 0;
  const celioDeviceA = new CelioDeviceMock((received: DataArray, history: DataArray) => {
    expect(received).toEqual(history)
    numberOfExchanges++;
    if (numberOfExchanges == successfulExchanges) done();
  }, 10)
  const celioDeviceC = new CelioDeviceMock((received: DataArray, history: DataArray) => {
    expect(received).toEqual(history)
    numberOfExchanges++;
    if (numberOfExchanges == successfulExchanges) done();
  }, 10)

  const websocketServiceA = new SocketIOService();
  const playerSessionServiceA = new PlayerSessionService(websocketServiceA);
  const linkDeviceServiceMockA = new LinkDeviceServiceMock(celioDeviceA, celioDeviceC);
  const linkDeviceExchangeServiceA = new LinkExchangeSession(new CommandEmitterSocketIO(websocketServiceA), new StatusEmitter(linkDeviceServiceMockA as any));
  await websocketServiceA.connect();
  let sessionInfo = await playerSessionServiceA.createSession(2)
  expect(sessionInfo.currentPlayers).toEqual(1);

  // B joins and leaves again before any device status was sent
  const websocketServiceB = new SocketIOService();
  const playerSessionServiceB = new PlayerSessionService(websocketServiceB);
  await websocketServiceB.connect();
  const partnerLeft = firstValueFrom(playerSessionServiceA.playerUpdate$.pipe(filter(update => update.state === PlayerState.Disconnected)));
  expect((await playerSessionServiceB.enterSession(sessionInfo.id)).currentPlayers).toEqual(2);
  playerSessionServiceB.leaveSession();
  await partnerLeft;

  // C takes the free spot and links with A
  const websocketServiceC = new SocketIOService();
  const playerSessionServiceC = new PlayerSessionService(websocketServiceC);
  const linkDeviceServiceMockC = new LinkDeviceServiceMock(celioDeviceC, celioDeviceA);
  const linkDeviceExchangeServiceC = new LinkExchangeSession(new CommandEmitterSocketIO(websocketServiceC), new StatusEmitter(linkDeviceServiceMockC as any));
  await websocketServiceC.connect();
  expect((await playerSessionServiceC.enterSession(sessionInfo.id)).currentPlayers).toEqual(2);

  await linkDeviceServiceMockA.connectDevice()
  await linkDeviceServiceMockC.connectDevice()
}));
