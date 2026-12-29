import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LinkAdapter } from '../../src/emulator/link/linkAdapter';
import { BlenderLinkDevice } from '../../src/services/linkDevice/blender.linkDevice';
import { EmulatorLinkDevice } from '../../src/services/linkDevice/emulator.linkDevice';
import { BERRIES, Berry } from '../../src/shared/blender/berries';
import {
  BlenderEvent,
  BlenderPhase,
  BlenderScore,
  BlenderStopReason,
} from '../../src/shared/blender/blenderPlayer';
import { CELIO, LinkTrainer } from '../../src/shared/gameLink';
import { BlenderSession } from '../../src/shared/blender/blenderSession';
import { Command, CommandType, LinkMode, LinkStatus, SetModeCommand } from '../../src/shared/linkExchange/common';
import { StatusEmitter } from '../../src/shared/linkExchange/statusEmitter/statusEmitter';
import { BlenderGame, CASE_FULL, FakePort, NO, NO_BERRIES, YES } from './blenderLinkGame';

const CHERI = BERRIES[0];
const SPELON = BERRIES.find((berry) => berry.name === 'SPELON')!;
const FRAME_MS = 17;
const TRAINERS: LinkTrainer[] = [CELIO, { name: 'BILL', id: 22222 }, { name: 'LANETTE', id: 33333 }];

const encode = (text: string) => Array.from(text, (c) => 0xbb + c.charCodeAt(0) - 65);

function berryData(berry: Berry): Uint8Array {
  const data = new Uint8Array(16);
  data.set([berry.itemId & 0xff, berry.itemId >> 8, ...encode(berry.name), 0xff]);
  data.set([...berry.flavors, berry.smoothness], 9);
  return data;
}

/** The game on the emulator's real link adapter, as the page connects it. */
class Bench {
  readonly port = new FakePort();
  readonly adapter = new LinkAdapter(this.port);
  readonly commands: CommandType[] = [];
  readonly game: BlenderGame;
  readonly emitter: StatusEmitter;
  readonly events: BlenderEvent[] = [];
  session: BlenderSession;
  players: BlenderLinkDevice[] = [];
  /** Set to make the device ignore link mode. */
  broken = false;
  /** How long a command takes to the device. */
  commandMs = 0;

  constructor(emerald = true, private readonly simulated = 1) {
    this.game = new BlenderGame(this.port, emerald, 1 + simulated);
    const device = new EmulatorLinkDevice(this.adapter);
    const send = device.sendCommand.bind(device);
    device.sendCommand = async (command: Command) => {
      this.commands.push(command.type);
      if (this.commandMs) await new Promise((resolve) => setTimeout(resolve, this.commandMs));
      if (this.broken && command.type === CommandType.SetMode) return true;
      return send(command);
    };
    this.emitter = new StatusEmitter(device);
    this.session = this.newSession();
  }

  newSession(): BlenderSession {
    this.players = TRAINERS.slice(0, this.simulated).map((trainer) => new BlenderLinkDevice(trainer, SPELON));
    this.session = new BlenderSession(this.emitter, this.players);
    this.session.events$.subscribe((event) => this.events.push(event));
    return this.session;
  }

  async start(): Promise<void> {
    const started = this.session.start();
    await vi.advanceTimersByTimeAsync(600);
    await started;
  }

  async frames(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      this.game.frame();
      await vi.advanceTimersByTimeAsync(FRAME_MS);
    }
  }

  async until(what: string, done: () => boolean, limit = 1500): Promise<void> {
    for (let i = 0; !done(); i++) {
      if (i > limit) throw new Error(`Hangs before: ${what} (${this.game.scene}, ${this.session.phase})`);
      await this.frames(1);
    }
  }

  phase(phase: BlenderPhase): Promise<void> {
    return this.until(phase, () => this.session.phase === phase);
  }

  scene(scene: string): Promise<void> {
    return this.until(scene, () => this.game.scene === scene);
  }

  set berry(berry: Berry) {
    this.players[0].partner.berry = berry;
  }

  async linkUp(): Promise<void> {
    this.game.talk();
    await this.phase(BlenderPhase.ChooseBerry);
    await this.scene('bag');
  }

  async blend(): Promise<void> {
    this.game.berry = berryData(CHERI);
    await this.phase(BlenderPhase.Intro);
    this.session.introFinished();
    await this.phase(BlenderPhase.Blending);
  }

  phases(): BlenderPhase[] {
    return this.events.flatMap((event) => (event.type === 'phase' ? [event.phase] : []));
  }

  of<T extends BlenderEvent['type']>(type: T): Extract<BlenderEvent, { type: T }>[] {
    return this.events.filter((event) => event.type === type) as Extract<BlenderEvent, { type: T }>[];
  }

  replies(command: number): number {
    return this.game.received[1].filter((words) => words[0] === command).length;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test.each([
  ['Emerald', true],
  ['Ruby/Sapphire', false],
])('a round with %s, then the game closes the link', async (_, emerald) => {
  const bench = new Bench(emerald);
  await bench.start();
  expect(bench.session.phase).toBe(BlenderPhase.AwaitGame);
  await bench.linkUp();
  expect(bench.of('opponent')).toEqual([{ type: 'opponent', name: 'MAY' }]);

  bench.game.presses = [0, 0x4523, 0, 0, 0x5432, 0x2345];
  await bench.blend();
  expect(bench.of('gameBerry')).toEqual([{ type: 'gameBerry', berry: CHERI }]);
  expect(Array.from(bench.game.berries[1].subarray(0, 15))).toEqual(
    Array.from(berryData(SPELON).fill(0xff, 8, 9).subarray(0, 15)),
  );

  await bench.phase(BlenderPhase.Results);
  expect(bench.of('score')).toEqual([
    { type: 'score', score: BlenderScore.Best, gameFrame: 2 },
    { type: 'score', score: BlenderScore.Good, gameFrame: 5 },
    { type: 'score', score: BlenderScore.Miss, gameFrame: 6 },
  ]);
  const clock = bench.of('clock').map((event) => event.gameFrame);
  expect(clock).toEqual([...clock].sort((a, b) => a - b));
  expect(clock.every((frame, i) => i === 0 || frame - clock[i - 1] <= 3)).toBe(true);
  expect(clock.at(-1)).toBeGreaterThanOrEqual(58);
  expect(bench.of('result')).toEqual([{ type: 'result', frames: 60, maxRpm: 18967 }]);

  // The simulated player waits for the game's
  await bench.frames(60);
  expect(bench.replies(0x2fff)).toBe(0);
  bench.game.answer = NO;
  await bench.scene('overworld');
  expect(bench.game.saves).toBe(1);
  expect(bench.of('decision')).toEqual([
    { type: 'decision', again: false, reason: BlenderStopReason.No },
  ]);
  expect(bench.phases()).toEqual([
    'linkup', 'chooseBerry', 'awaitBerries', 'intro', 'awaitStart', 'blending', 'results', 'saving',
    'awaitGame',
  ]);
  // Two before and during the blending, eight for saving
  expect(bench.replies(0x2ffe)).toBe(10);
  expect(bench.replies(0xbbbb)).toBe(3);
  await bench.session.stop();
});

test('another round, without a new link-up', async () => {
  const bench = new Bench();
  await bench.start();
  await bench.linkUp();
  await bench.blend();
  await bench.phase(BlenderPhase.Results);
  bench.game.answer = YES;
  await bench.phase(BlenderPhase.ChooseBerry);
  expect(bench.game.saves).toBe(0);
  await bench.scene('bag');
  expect(bench.game.saves).toBe(1);
  // The repeated decisions count once
  expect(bench.game.decisionsSent).toBeGreaterThan(1);
  expect(bench.of('decision')).toEqual([{ type: 'decision', again: true }]);
  expect(bench.session.phase).toBe(BlenderPhase.ChooseBerry);

  // Another berry for the next round
  bench.berry = CHERI;
  bench.game.berry = berryData(SPELON);
  await bench.phase(BlenderPhase.Intro);
  expect(bench.of('gameBerry')[1]).toEqual({ type: 'gameBerry', berry: SPELON });
  bench.session.introFinished();
  await bench.phase(BlenderPhase.Blending);
  expect(bench.game.berries[1][0]).toBe(CHERI.itemId);
  bench.session.press(1);
  await bench.phase(BlenderPhase.Results);
  expect(bench.game.scores[1]).toEqual([BlenderScore.Best]);
  bench.game.answer = NO;
  await bench.scene('overworld');
  expect(bench.of('decision')[1]).toEqual({ type: 'decision', again: false, reason: BlenderStopReason.No });
  expect(bench.game.linkups).toBe(1);
});

test.each([
  ['says no', NO, BlenderStopReason.No],
  ['has no berries', NO_BERRIES, BlenderStopReason.NoBerries],
  ['has a full Pokéblock Case', CASE_FULL, BlenderStopReason.CaseFull],
])("stops when the game's player %s", async (_, answer, reason) => {
  const bench = new Bench(true, 3);
  await bench.start();
  await bench.linkUp();
  await bench.blend();
  await bench.phase(BlenderPhase.Results);
  bench.game.answer = answer;
  await bench.scene('overworld');
  expect(bench.game.answers).toEqual([answer, YES, YES, YES]);
  expect(bench.of('decision')).toEqual([{ type: 'decision', again: false, reason }]);
  expect(bench.session.phase).toBe(BlenderPhase.AwaitGame);
});

test('the start waits for the end of our intro', async () => {
  const bench = new Bench();
  await bench.start();
  await bench.linkUp();
  bench.game.berry = berryData(CHERI);
  await bench.phase(BlenderPhase.Intro);
  expect(bench.replies(0x2ffe)).toBe(1);
  // The game's intro ends first
  await bench.frames(300);
  expect(bench.game.scene).toBe('intro');
  expect(bench.replies(0x2ffe)).toBe(1);
  bench.session.introFinished();
  await bench.phase(BlenderPhase.Blending);
});

test('a berry can change until the game asks for it', async () => {
  const bench = new Bench();
  await bench.start();
  bench.berry = BERRIES[5];
  await bench.linkUp();
  bench.berry = CHERI;
  bench.game.berry = berryData(SPELON);
  await bench.phase(BlenderPhase.AwaitBerries);
  bench.berry = BERRIES[6];
  await bench.scene('intro');
  expect(bench.game.berries[1][0]).toBe(CHERI.itemId);
});

test.each([
  [2, true],
  [3, true],
  [2, false],
  [3, false],
])('%i simulated players, Emerald: %s', async (simulated, emerald) => {
  const bench = new Bench(emerald, simulated);
  const berries = BERRIES.slice(1, 1 + simulated);
  bench.players.forEach((player, i) => (player.partner.berry = berries[i]));
  await bench.start();
  for (let round = 1; round <= 3; round++) {
    // The last round is on a new link
    if (round !== 2) await bench.linkUp();
    await bench.blend();
    expect(bench.game.linkPlayers.slice(1).map((player) => Array.from(player.subarray(24, 32)))).toEqual(
      TRAINERS.slice(0, simulated).map(({ name }) => [...encode(name), ...new Array(8 - name.length).fill(0xff)]),
    );
    expect(bench.game.cards.slice(1).map((card) => card[0x0e] | (card[0x0f] << 8))).toEqual(
      TRAINERS.slice(0, simulated).map(({ id }) => id),
    );
    expect(bench.game.berries.slice(1).map((berry) => berry[0])).toEqual(berries.map(({ itemId }) => itemId));
    // All at once, then each for itself
    for (let seat = 1; seat <= simulated; seat++) bench.session.press(seat);
    bench.session.press(simulated);
    await bench.phase(BlenderPhase.Results);
    for (let seat = 1; seat <= simulated; seat++) {
      expect(bench.game.scores[seat]).toEqual(seat === simulated ? [BlenderScore.Best, BlenderScore.Best] : [BlenderScore.Best]);
    }
    bench.game.answer = round === 1 ? YES : NO;
    if (round === 1) {
      await bench.scene('bag');
      await bench.phase(BlenderPhase.ChooseBerry);
    } else await bench.scene('overworld');
  }
  expect(bench.of('decision').map((event) => event.again)).toEqual([true, false, false]);
  expect(bench.of('clock').length).toBeGreaterThan(0);
  expect(bench.game.linkups).toBe(2);
  await bench.session.stop();
  bench.newSession();
  await bench.start();
  await bench.linkUp();
});

test('every press is a score of its own, and calls outside their phase do nothing', async () => {
  const bench = new Bench();
  const all = () => {
    bench.session.press(1);
    bench.session.introFinished();
  };
  all();
  await bench.start();
  all();
  bench.game.talk();
  await bench.phase(BlenderPhase.Linkup);
  all();
  await bench.phase(BlenderPhase.ChooseBerry);
  all();
  bench.game.berry = berryData(CHERI);
  all();
  await bench.phase(BlenderPhase.Intro);
  await bench.scene('intro');
  expect(bench.game.berries[1][0]).toBe(SPELON.itemId);
  bench.session.press(1);
  bench.session.introFinished();
  bench.session.introFinished();
  bench.session.press(1);
  await bench.phase(BlenderPhase.Blending);
  const presses = new Array(5).fill(BlenderScore.Best);
  presses.forEach(() => bench.session.press(1));
  await bench.frames(10);
  expect(bench.game.scores[1]).toEqual(presses);
  await bench.phase(BlenderPhase.Results);
  bench.session.press(1);
  bench.game.answer = YES;
  await bench.phase(BlenderPhase.Saving);
  all();
  await bench.scene('bag');
  expect(bench.game.scores).toEqual([]);
});

test("the game's own berry values, an Enigma Berry and a broken one", async () => {
  const bench = new Bench();
  await bench.start();
  await bench.linkUp();
  const enigma = { itemId: 175, name: 'NIGMA', flavors: [40, 0, 7, 0, 1], smoothness: 40 };
  bench.game.berry = berryData(enigma);
  await bench.phase(BlenderPhase.Intro);
  expect(bench.of('gameBerry')[0].berry).toEqual(enigma);
  bench.session.introFinished();
  await bench.phase(BlenderPhase.Results);
  bench.game.answer = YES;
  await bench.phase(BlenderPhase.ChooseBerry);
  bench.game.berry = new Uint8Array(16).fill(0xff);
  await bench.phase(BlenderPhase.Intro);
  expect(bench.of('gameBerry')[1].berry).toMatchObject({ itemId: 175, name: 'ENIGMA' });
});

test('the player links up again after a round', async () => {
  const bench = new Bench();
  await bench.start();
  for (let linkup = 1; linkup <= 3; linkup++) {
    await bench.linkUp();
    await bench.blend();
    await bench.phase(BlenderPhase.Results);
    bench.game.answer = NO;
    await bench.scene('overworld');
    expect(bench.session.phase).toBe(BlenderPhase.AwaitGame);
    expect(bench.game.linkups).toBe(linkup);
    await bench.frames(linkup === 1 ? 60 : 1);
  }
});

test('a game that links for something else leaves with different selections', async () => {
  const bench = new Bench();
  await bench.start();
  bench.game.linkType = 0x1133;
  bench.game.talk();
  await bench.scene('closing');
  await bench.scene('overworld');
  expect(bench.of('otherRoom')).toHaveLength(1);
  expect(bench.game.linkups).toBe(0);
  expect(bench.phases()).toEqual(['linkup', 'awaitGame']);

  bench.game.linkType = 0x4411;
  await bench.linkUp();
  await bench.blend();
});

test('the game leaves the link in the middle of a round', async () => {
  const bench = new Bench();
  await bench.start();
  await bench.linkUp();
  await bench.blend();
  // The adapter ends its link section, as after both games closed
  (bench.adapter as unknown as { section: { finish(): void } }).section.finish();
  bench.game.powerOff();
  await bench.frames(1);
  expect(bench.session.phase).toBe(BlenderPhase.AwaitGame);
  await bench.frames(60);
  await bench.linkUp();
  await bench.blend();

  // The adapter ends link mode
  bench.adapter.stop();
  bench.game.powerOff();
  await bench.frames(1);
  expect(bench.session.phase).toBe(BlenderPhase.AwaitGame);
  await bench.session.stop();
  bench.newSession();
  await bench.start();
  await bench.linkUp();
  await bench.blend();
});

test('stop() in every phase, then a new session on the same device', async () => {
  const phases = [
    BlenderPhase.AwaitGame, BlenderPhase.Linkup, BlenderPhase.ChooseBerry, BlenderPhase.Intro, BlenderPhase.Blending,
    BlenderPhase.Results,
  ];
  const bench = new Bench();
  for (const last of phases) {
    await bench.start();
    if (last !== BlenderPhase.AwaitGame) {
      bench.game.talk();
      await bench.phase(BlenderPhase.Linkup);
    }
    if (last === BlenderPhase.ChooseBerry) await bench.phase(last);
    if (phases.indexOf(last) > 2) {
      await bench.phase(BlenderPhase.ChooseBerry);
      bench.game.berry = berryData(CHERI);
      await bench.phase(BlenderPhase.Intro);
      if (last !== BlenderPhase.Intro) bench.session.introFinished();
      await bench.phase(last);
    }
    await Promise.all([bench.session.stop(), bench.session.stop()]);
    expect(bench.session.phase).toBe(BlenderPhase.AwaitGame);
    expect(bench.adapter.active).toBe(false);
    bench.game.powerOff();
    bench.newSession();
  }
  await bench.start();
  await bench.linkUp();
  await bench.blend();
});

test('a listener that stops the session on an event', async () => {
  const bench = new Bench();
  await bench.start();
  await bench.linkUp();
  await bench.blend();
  bench.session.events$.subscribe((event) => {
    if (event.type === 'result') void bench.session.stop();
  });
  await bench.until('result', () => bench.of('result').length > 0);
  await bench.frames(1);
  expect(bench.session.phase).toBe(BlenderPhase.AwaitGame);
  expect(bench.phases()).not.toContain(BlenderPhase.Results);
  expect(bench.adapter.active).toBe(false);
});

test('stop() during start()', async () => {
  const bench = new Bench();
  for (const after of [0, 1, 250, 499, 500, 501]) {
    const started = bench.session.start();
    await vi.advanceTimersByTimeAsync(after);
    const stopped = bench.session.stop();
    await vi.advanceTimersByTimeAsync(3000);
    await started;
    await stopped;
    expect(bench.adapter.active, `stopped after ${after} ms`).toBe(false);
  }
});

test.each([0, 1, 250, 499, 500, 501, 600])(
  'a new session right after stop(), %i ms into the start',
  async (after) => {
    const bench = new Bench();
    bench.commandMs = 20;
    const first = bench.session.start();
    await vi.advanceTimersByTimeAsync(after);
    void bench.session.stop();
    bench.newSession();
    // Stopped before it began, and started again
    void bench.session.start();
    void bench.session.stop();
    const second = bench.session.start();
    expect(bench.session.start()).toBe(second);
    await vi.advanceTimersByTimeAsync(3000);
    await Promise.all([first, second]);
    expect(bench.adapter.active).toBe(true);
    // Link mode was only on for a session that wasn't stopped yet
    expect(bench.commands.at(-1)).not.toBe(CommandType.Cancel);
    await bench.linkUp();
    await bench.blend();
    await bench.phase(BlenderPhase.Results);
  },
);

test('start() rejects when link mode cannot be enabled, and can be tried again', async () => {
  const bench = new Bench();
  bench.broken = true;
  const failed = expect(bench.session.start()).rejects.toThrow('Timed out');
  await vi.advanceTimersByTimeAsync(3000);
  await failed;
  expect(bench.commands.at(-1)).toBe(CommandType.Cancel);
  expect(bench.adapter.active).toBe(false);

  bench.broken = false;
  await bench.start();
  await bench.linkUp();
});

test("the game's emitter still works after stop()", async () => {
  const bench = new Bench();
  await bench.start();
  await bench.session.stop();
  const statuses: LinkStatus[] = [];
  bench.emitter.status$().subscribe((status) => statuses.push(status));
  statuses.length = 0;
  void bench.emitter.receiveCommand(new SetModeCommand(LinkMode.onlineLink));
  await vi.advanceTimersByTimeAsync(1);
  // Nobody answers with player settings anymore
  expect(statuses).toEqual([LinkStatus.DeviceReady, LinkStatus.AwaitPlayerSettings]);
});
