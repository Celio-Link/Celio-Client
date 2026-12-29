import { beforeEach, expect, test } from 'vitest';
import { BlenderLinkDevice } from '../../src/services/linkDevice/blender.linkDevice';
import { BERRIES } from '../../src/shared/blender/berries';
import { BlenderEvent, BlenderPhase, BlenderScore, BlenderStopReason } from '../../src/shared/blender/blenderPlayer';
import { CELIO } from '../../src/shared/gameLink';
import {
  CancelCommand,
  ConnectLinkCommand,
  DataArray,
  LinkMode,
  LinkStatus,
  PlayerSettingsCommand,
  SetModeCommand,
  StartHandshakeCommand,
} from '../../src/shared/linkExchange/common';

// The simulated player's device on its own, with commands as the game's adapter delivers them

let device: BlenderLinkDevice;
let statuses: LinkStatus[];
let packets: number[][];
let events: BlenderEvent[];

const packet = (...commands: number[][]): DataArray => {
  const data = new Array<number>(51).fill(0);
  commands.forEach((words, i) =>
    words.forEach((word, w) => {
      data[i * 17 + 1 + w * 2] = word & 0xff;
      data[i * 17 + 2 + w * 2] = word >> 8;
    }),
  );
  return data as DataArray;
};
/** Sends the commands in one packet and returns the replies. */
const game = (...commands: number[][]): number[][] => {
  packets.length = 0;
  void device.sendData(packet(...commands));
  return packets.flatMap((data) =>
    [0, 17, 34]
      .filter((at) => data[at] === 1)
      .map((at) => Array.from({ length: 8 }, (_, i) => data[at + 1 + i * 2] | (data[at + 2 + i * 2] << 8))),
  );
};
const block = (size: number, ...words: number[]): number[][] => {
  const commands = [[0xbbbb, size, 0x80]];
  for (let i = 0; i < Math.ceil(size / 14); i++) commands.push([0x8888, ...words.slice(i * 7, i * 7 + 7)]);
  return commands;
};
const sendBlock = (size: number, ...words: number[]) => block(size, ...words).flatMap((words) => game(words));

const STANDBY = [0x2ffe, 0, 0, 0, 0, 0, 0, 0];
const CLOSE = [0x5fff, 0, 0, 0, 0, 0, 0, 0];

/** The steps of a round, each up to the phase it leads to. */
const STEPS: [BlenderPhase, () => void][] = [
  [BlenderPhase.Linkup, () => void device.sendCommand(new ConnectLinkCommand())],
  [BlenderPhase.ChooseBerry, () => void game([0x2222, 0x4411], [0xcccc, 2])],
  [BlenderPhase.AwaitBerries, () => void game([0x2ffe], [0xcccc, 4])],
  [BlenderPhase.Intro, () => void sendBlock(40, 134)],
  [BlenderPhase.AwaitStart, () => device.partner.introFinished()],
  [BlenderPhase.Blending, () => void game([0x2ffe], [0x4444])],
  [BlenderPhase.Results, () => sendBlock(40, 0x1234, 1, 9000)],
  [BlenderPhase.Saving, () => void game([0x2fff, 0x2222])],
];
function advanceTo(phase: BlenderPhase): void {
  for (const [next, step] of STEPS) {
    step();
    expect(device.partner.phase).toBe(next);
    if (next === phase) return;
  }
}

beforeEach(() => {
  device = new BlenderLinkDevice(CELIO, BERRIES[0]);
  statuses = [];
  packets = [];
  events = [];
  device.statusEvents$.subscribe((status) => statuses.push(status));
  device.dataEvents$.subscribe((data) => packets.push([...data]));
  device.partner.events$.subscribe((event) => events.push(event));
  void device.sendCommand(new SetModeCommand(LinkMode.onlineLink));
  void device.sendCommand(new PlayerSettingsCommand(2, 1));
});

test('the statuses of a link device', async () => {
  expect(statuses.splice(0)).toEqual([
    LinkStatus.DeviceReady, LinkStatus.AwaitPlayerSettings, LinkStatus.HandshakeReceived,
  ]);
  expect(await device.sendCommand(new StartHandshakeCommand())).toBe(true);
  expect(statuses).toEqual([]);
  expect(device.partner.phase).toBe(BlenderPhase.Linkup);
  expect(await device.sendCommand(new ConnectLinkCommand())).toBe(true);
  expect(statuses.splice(0)).toEqual([LinkStatus.LinkConnected]);
  expect(game([0x5fff])).toEqual([CLOSE]);
  expect(statuses.splice(0)).toEqual([LinkStatus.LinkReconnecting, LinkStatus.HandshakeReceived]);
  await device.sendCommand(new CancelCommand());
  await device.sendCommand(new CancelCommand());
  expect(statuses.splice(0)).toEqual([LinkStatus.LinkClosed]);
  // Not in link mode
  await device.sendCommand(new ConnectLinkCommand());
  expect(statuses).toEqual([]);
  expect(game([0x2ffe])).toEqual([]);
});

test('a berry request ends the saving, however many standbys it took', () => {
  advanceTo(BlenderPhase.Saving);
  game([0x2ffe]);
  expect(game([0x2ffe], [0xcccc, 4])[0]).toEqual(STANDBY);
  expect(device.partner.phase).toBe(BlenderPhase.AwaitBerries);
});

test('another seat, and packets of the other simulated players', () => {
  void device.sendCommand(new SetModeCommand(LinkMode.onlineLink));
  void device.sendCommand(new PlayerSettingsCommand(4, 3));
  advanceTo(BlenderPhase.Linkup);
  packets.length = 0;
  game([0x2ffe]);
  expect(packets[0][0]).toBe(3);
  const others = packet([0x2ffe], [0x5fff]);
  others[0] = others[17] = 1 as DataArray[0];
  packets.length = 0;
  void device.sendData(others);
  expect(packets).toEqual([]);
  expect(device.partner.phase).toBe(BlenderPhase.Linkup);
});

test('unused blocks of a packet are the seat of the game, whose adapter skips them', () => {
  advanceTo(BlenderPhase.Linkup);
  game([0x2ffe]);
  expect(packets).toHaveLength(1);
  expect([packets[0].length, packets[0][0], packets[0][17], packets[0][34]]).toEqual([51, 1, 0, 0]);
});

test.each([
  [0, 200], [1, 200], [2, 100], [3, 220], [4, 40], [9, 200],
])('block request %i gets a block of %i bytes', (type, size) => {
  advanceTo(BlenderPhase.Linkup);
  const replies = game([0xcccc, type]);
  expect(replies[0].slice(0, 3)).toEqual([0xbbbb, size, 0x81]);
  expect(replies.slice(1).map((words) => words[0])).toEqual(new Array(Math.ceil(size / 14)).fill(0x8888));
});

test.each(STEPS.map(([phase]) => phase))('the game closes or opens the link in %s', (phase) => {
  advanceTo(phase);
  // Nothing after the close counts
  expect(game([0x5fff], [0x2ffe])).toEqual([CLOSE]);
  expect(device.partner.phase).toBe(BlenderPhase.AwaitGame);
  expect(game([0x5fff])).toEqual([]);

  advanceTo(phase);
  void device.sendCommand(new ConnectLinkCommand());
  expect(device.partner.phase).toBe(BlenderPhase.Linkup);
  // Nothing is left of the round before
  expect(game([0x2ffe])).toEqual([STANDBY]);
  advanceTo(BlenderPhase.Saving);
});

test('a held standby ends with its link', () => {
  advanceTo(BlenderPhase.Intro);
  game([0x2ffe], [0xbbbb, 60, 0x80]);
  // Linked anew without a close
  advanceTo(BlenderPhase.Intro);
  packets.length = 0;
  device.partner.introFinished();
  expect(packets).toEqual([]);
});

test('a held standby is not answered twice', () => {
  advanceTo(BlenderPhase.Intro);
  expect(game([0x2ffe])).toEqual([]);
  packets.length = 0;
  device.partner.introFinished();
  device.partner.introFinished();
  expect(packets).toHaveLength(1);
});

test("says yes once, after the game's player", () => {
  advanceTo(BlenderPhase.Results);
  expect(game([0x2fff, 0x8888])).toEqual([[0x2fff, 0x7779, 0, 0, 0, 0, 0, 0]]);
  expect(game([0x2fff, 0x8888])).toEqual([]);
  expect(game([0x2fff, 0x1111, 0x8888, 0])).toEqual([]);
  expect(device.partner.phase).toBe(BlenderPhase.Saving);
});

test('saving answers every standby at once and ends with the eighth', () => {
  advanceTo(BlenderPhase.Saving);
  for (let i = 1; i <= 8; i++) {
    expect(device.partner.phase).toBe(BlenderPhase.Saving);
    expect(game([0x2fff, 0x2222], [0x2ffe])).toEqual([STANDBY]);
  }
  expect(device.partner.phase).toBe(BlenderPhase.ChooseBerry);
  expect(events.filter((event) => event.type === 'decision')).toEqual([{ type: 'decision', again: true }]);
});

test('frames and scores are counted while blending, and only real scores', () => {
  advanceTo(BlenderPhase.Blending);
  events.length = 0;
  game([0x4444, 1, 0x4523], [0x4444, 1, 0x1111], [0x4444, 1, 0x2345]);
  expect(events).toEqual([
    { type: 'score', score: BlenderScore.Best, gameFrame: 1 },
    { type: 'score', score: BlenderScore.Miss, gameFrame: 3 },
    { type: 'clock', gameFrame: 3 },
  ]);
  sendBlock(40, 0x1234, 1, 9000);
  events.length = 0;
  game([0x4444, 1, 0x4523]);
  expect(events).toEqual([]);
});

test('broken data from the game', () => {
  advanceTo(BlenderPhase.Linkup);
  // A link player without its magic, block data without a block, a block of an impossible size
  sendBlock(60, 1, 2, 3);
  game([0x8888, 1], [0xbbbb, 0], [0x8888, 1]);
  game([0xbbbb, 0xffff], [0x8888, 1], [0x1234, 5]);
  expect(events.filter((event) => event.type !== 'phase')).toEqual([]);

  advanceTo(BlenderPhase.AwaitBerries);
  sendBlock(100, 134);
  expect(device.partner.phase).toBe(BlenderPhase.AwaitBerries);
  void device.sendCommand(new ConnectLinkCommand());
  advanceTo(BlenderPhase.Results);
  expect(events.at(-2)).toEqual({ type: 'result', frames: 0x11234, maxRpm: 9000 });
  game([0x2fff, 0x1111, 0x1234, 7]);
  expect(events.at(-2)).toEqual({ type: 'decision', again: false, reason: BlenderStopReason.No });
});
