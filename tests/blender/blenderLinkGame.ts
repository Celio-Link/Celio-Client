import { GbaLinkPort, LinkRole } from '../../src/emulator/link/gbaLinkPort';

/**
 * A game at the link Berry Blender as seat 0, frame by frame as Emerald and Ruby/Sapphire run it (link.c,
 * cable_club.c, berry_blender.c), on the link port of an emulated GBA. It throws on everything the real game would
 * hang on, misread or take for something else later.
 */

const MASTER_HANDSHAKE = 0x8fff;
const SLAVE_HANDSHAKE = 0xb9a0;
const LINK_TIMEOUT_FRAMES = 600;
const BLOCK_SIZES = [200, 200, 100, 220, 40];
const MAGIC = 'GameFreak inc.';
const INTRO_FRAMES = 40;
const SLOWDOWN_FRAMES = 20;

export const LINKTYPE_BLENDER = 0x4411;
export const YES = 0x7779;
export const NO = 0x8888;
export const NO_BERRIES = 0x9999;
export const CASE_FULL = 0xaaaa;

type Script = Generator<void, void, void>;

enum Cable {
  Closed,
  Handshake,
  Linked,
}

/** The adapter's side of the port: what it staged for the next transfer. */
export class FakePort implements GbaLinkPort {
  private slots: readonly number[] = [];
  private handler: ((rx: number) => void) | null = null;
  role = LinkRole.None;

  configure(role: LinkRole): void {
    this.role = role;
    this.slots = [];
  }

  stage(slots: readonly number[]): void {
    this.slots = slots.slice();
  }

  clock(): void {}

  setTransferHandler(handler: ((rx: number) => void) | null): void {
    this.handler = handler;
  }

  /** One transfer the game clocks. Returns the other players' words, by seat from 1. */
  transfer(word: number): number[] {
    const others = [1, 2, 3].map((seat) => (this.role === LinkRole.Parent ? (this.slots[seat] ?? 0xffff) : 0xffff));
    this.handler?.(word);
    return others;
  }
}

export class BlenderGame {
  // What the game's player does
  linkType = LINKTYPE_BLENDER;
  confirms = true;
  berry: Uint8Array | null = null;
  presses: number[] = [];
  blendFrames = 60;
  answer: number | null = null;

  // What the game saw
  scene = 'overworld';
  frames = 0;
  rounds = 0;
  saves = 0;
  linkups = 0;
  blendFrame = 0;
  decisionsSent = 0;
  // By seat, the game's own too
  berries: Uint8Array[] = [];
  cards: Uint8Array[] = [];
  linkPlayers: Uint8Array[] = [];
  scores: number[][] = [];
  answers: (number | null)[] = [];
  /** Every command, in the order the game got them. */
  readonly received: number[][][];

  private cable = Cable.Closed;
  private sendCmd: number[] = [];
  private window: number[][] | null = null;
  private script: Script | null = null;

  // Link state, by seat
  private standbys = this.none();
  private closes = this.none();
  private blockFlags = this.none();
  private playerBlocks = this.none();
  private blocks: ({ size: number; data: number[] } | null)[] = [];
  private buffers: Uint8Array[] = [];
  private outgoing: number[][] = [];
  private sendBuffer = new Uint8Array(256);
  /** The size of the block each player owes. */
  private owed: (number | null)[] = [];
  private standbySeen = false;
  private closeSeen = false;
  private keysSeen = false;
  private promptOpen = false;
  private decision: number | null = null;

  constructor(
    private readonly port: FakePort,
    private readonly emerald = true,
    private readonly players = 2,
  ) {
    this.received = Array.from({ length: players }, () => []);
  }

  private none(): boolean[] {
    return new Array<boolean>(this.players).fill(false);
  }

  get linked(): boolean {
    return this.cable === Cable.Linked;
  }

  /** The player talks to the attendant. */
  talk(): void {
    if (this.scene !== 'overworld') throw new Error(`The player can't talk now: ${this.scene}`);
    this.script = this.main();
  }

  powerOff(): void {
    this.script = null;
    this.cable = Cable.Closed;
    this.scene = 'overworld';
  }

  frame(): void {
    this.frames++;
    const received = this.window;
    this.window = null;
    if (this.cable === Cable.Linked) {
      const own = Array.from({ length: 8 }, (_, i) => this.sendCmd[i] ?? 0);
      this.port.transfer(0);
      const others = own.map((word) => this.port.transfer(word));
      this.window = [own];
      for (let seat = 1; seat < this.players; seat++) this.window[seat] = others.map((words) => words[seat - 1]);
      if (others.some((words) => words.slice(this.players - 1).some((word) => word !== 0xffff))) this.fail('Too many players');
    }
    this.sendCmd = [];
    received?.forEach((words, seat) => this.process(seat, words));
    const next = this.outgoing.shift();
    if (next) this.sendCmd = next;
    if (this.script?.next().done) this.script = null;
  }

  private fail(message: string): never {
    throw new Error(`${message} (${this.scene}, round ${this.rounds})`);
  }

  // ProcessRecvCmds
  private process(seat: number, words: number[]): void {
    if (words[0] === 0) {
      if (words.some((word) => word !== 0)) this.fail('Data without a command');
      return;
    }
    this.received[seat].push(words);
    if (seat > 0) this.check(seat, words);
    switch (words[0]) {
      case 0x2222:
        this.sendBlock(linkPlayer(words[1]));
        this.owed = new Array(this.players).fill(60);
        break;
      case 0xcccc:
        this.sendBlock(this.sendBuffer.slice(0, BLOCK_SIZES[words[1]]));
        this.owed = new Array(this.players).fill(BLOCK_SIZES[words[1]]);
        break;
      case 0xbbbb:
        this.blocks[seat] = { size: words[1], data: [] };
        break;
      case 0x8888: {
        const block = this.blocks[seat]!;
        for (const word of words.slice(1)) block.data.push(word & 0xff, word >> 8);
        if (block.data.length < block.size) break;
        this.blocks[seat] = null;
        this.buffers[seat] = Uint8Array.from(block.data.slice(0, block.size));
        if (!this.playerBlocks[seat]) this.playerBlocks[seat] = true;
        else this.blockFlags[seat] = true;
        break;
      }
      case 0x2ffe:
        this.standbys[seat] = true;
        if (seat === 0) this.standbySeen = true;
        break;
      case 0x5fff:
        this.closes[seat] = true;
        if (seat === 0) this.closeSeen = true;
        break;
      case 0x4444:
        if (seat === 0) this.keysSeen = true;
        else (this.scores[seat] ??= []).push(words[2]);
        break;
      case 0x2fff:
        if (words[1] === 0x2222 || words[1] === 0x1111) this.decision = words[1];
        else this.answers[seat] = words[1];
        break;
    }
  }

  // The rules the other players have to follow
  private check(seat: number, words: number[]): void {
    const hex = words.map((word) => word.toString(16)).join(' ');
    switch (words[0]) {
      case 0x2ffe:
        if (!this.standbySeen) this.fail('A standby reply the game did not ask for');
        if (this.standbys[seat]) this.fail('A second reply to one standby');
        break;
      case 0xbbbb:
        if (this.owed[seat] == null) this.fail(`A block the game did not ask for: ${hex}`);
        if (words[1] !== this.owed[seat]) this.fail(`A block of ${words[1]} bytes instead of ${this.owed[seat]}`);
        if (words[2] !== 0x80 + seat) this.fail(`A block of the wrong seat: ${hex}`);
        this.owed[seat] = null;
        break;
      case 0x8888:
        if (!this.blocks[seat]) this.fail('Block data without a block');
        break;
      case 0x4444:
        if (!this.keysSeen) this.fail('A score before the game started blending');
        if (![0x4523, 0x5432, 0x2345].includes(words[2])) this.fail(`Not a score: ${hex}`);
        break;
      case 0x2fff:
        if (!this.promptOpen) this.fail('An answer to no question');
        if (this.answers[seat] != null) this.fail('A second answer');
        if (words[1] !== YES && words[1] !== NO) this.fail(`Not an answer: ${hex}`);
        break;
      case 0x5fff:
        if (!this.closeSeen) this.fail('Closed before the game did');
        if (this.closes[seat]) this.fail('Closed twice');
        break;
      default:
        this.fail(`A command only the leader or no one sends: ${hex}`);
    }
  }

  private sendBlock(data: Uint8Array): void {
    if (this.outgoing.length > 0) this.fail('Two blocks at once');
    this.outgoing.push([0xbbbb, data.length, 0x80], [], []);
    for (let at = 0; at < data.length; at += 14) {
      const words = [0x8888];
      for (let i = at; i < at + 14; i += 2) words.push((data[i] ?? 0) | ((data[i + 1] ?? 0) << 8));
      this.outgoing.push(words);
    }
  }

  private send(...words: number[]): void {
    if (this.sendCmd.length > 0) this.fail('Two commands in one frame');
    this.sendCmd = words;
  }

  private *main(): Script {
    this.scene = 'linkup';
    this.resetLink();
    this.cable = Cable.Handshake;
    while (this.port.transfer(SLAVE_HANDSHAKE).filter((word) => word === SLAVE_HANDSHAKE).length !== this.players - 1 || !this.confirms) yield;
    yield;
    this.port.transfer(MASTER_HANDSHAKE);
    this.cable = Cable.Linked;
    yield;
    yield;
    this.send(0x2222, this.linkType);
    let waited = 0;
    while (!this.playerBlocks.every((received) => received)) {
      if (++waited > LINK_TIMEOUT_FRAMES) this.fail('Connection error');
      yield;
    }
    this.linkPlayers = this.buffers.slice();
    for (const player of this.linkPlayers) {
      const text = (at: number) => String.fromCharCode(...player.subarray(at, at + MAGIC.length));
      if (text(0) !== MAGIC || text(44) !== MAGIC) this.fail('Link error');
    }
    if (this.linkPlayers.some((player) => (player[36] | (player[37] << 8)) !== this.linkType)) {
      yield* this.closeLink();
      this.scene = 'overworld';
      return;
    }
    this.send(0xcccc, 2);
    yield* this.bothBlocks();
    this.cards = this.buffers.slice();
    this.blockFlags = this.none();
    this.linkups++;
    while (yield* this.round());
    for (let i = 0; i < 30; i++) yield;
    yield* this.closeLink();
    this.scene = 'overworld';
  }

  private *round(): Generator<void, boolean, void> {
    this.rounds++;
    this.scene = 'bag';
    this.keysSeen = false;
    this.scores = [];
    this.answers = [];
    this.berries = [];
    this.decision = null;
    while (!this.berry) yield;
    this.scene = 'berries';
    this.sendBuffer.set(this.berry);
    this.berry = null;
    yield* this.standby();
    this.blockFlags = this.none();
    this.send(0xcccc, 4);
    for (let i = 0; i < 20; i++) yield;
    yield* this.bothBlocks();
    this.berries = this.buffers.map((buffer) => buffer.slice(0, 16));
    this.blockFlags = this.none();

    this.scene = 'intro';
    for (let i = 0; i < INTRO_FRAMES; i++) yield;
    yield* this.standby();

    this.scene = 'blending';
    yield;
    this.blendFrame = 0;
    this.send(0x4444, 0, 0);
    while (this.blendFrame < this.blendFrames) {
      yield;
      this.blendFrame++;
      this.send(0x4444, 1, this.presses.shift() ?? 0);
    }
    for (let i = 0; i < SLOWDOWN_FRAMES; i++) {
      yield;
      if (this.emerald) this.send(0x4444, 0, 0);
    }
    yield;

    this.scene = 'results';
    if (this.blockFlags.some((received) => received)) this.fail('A block before the result');
    // Leftover memory behind the time and the maximum speed
    const result = new Uint8Array(40).fill(0xee);
    new DataView(result.buffer).setUint32(0, this.blendFrame, true);
    new DataView(result.buffer).setUint16(4, 18967, true);
    this.sendBlock(result);
    while (!this.blockFlags.some((received) => received)) yield;
    if (this.blockFlags.slice(1).some((received) => received)) this.fail('A block in place of the result');
    this.blockFlags = this.none();

    this.promptOpen = true;
    let answered = false;
    while (this.decision === null) {
      if (this.answer !== null && !answered) {
        answered = true;
        this.send(0x2fff, this.answer);
        this.answer = null;
      } else if (this.answers.filter((answer) => answer != null).length === this.players) {
        const stopped = this.answers.findIndex((answer) => answer !== YES);
        // Again every frame until its own copy is back
        if (stopped < 0) this.send(0x2fff, 0x2222);
        else this.send(0x2fff, 0x1111, this.answers[stopped]!, stopped);
        this.decisionsSent++;
      }
      yield;
    }
    this.promptOpen = false;

    this.scene = 'saving';
    yield* this.standby();
    yield* this.standby();
    for (let sector = 0; sector < 5; sector++) {
      for (let i = 0; i < 10; i++) yield;
      yield* this.standby();
    }
    for (let i = 0; i < 6; i++) yield;
    yield* this.standby();
    this.saves++;
    this.scene = 'saved';
    for (let i = 0; i < 16; i++) yield;
    return this.decision === 0x2222;
  }

  private *bothBlocks(): Script {
    while (!this.blockFlags.every((received) => received)) yield;
  }

  // LinkCB_Standby
  private *standby(): Script {
    if (this.standbys.slice(1).some((ready) => ready)) this.fail('The standby was opened early');
    yield;
    this.standbySeen = false;
    this.send(0x2ffe);
    while (!this.standbys.every((ready) => ready)) yield;
    this.standbys = this.none();
    this.standbySeen = false;
  }

  private *closeLink(): Script {
    this.scene = 'closing';
    yield;
    this.send(0x5fff, 0);
    while (!this.closes.every((ready) => ready)) yield;
    this.cable = Cable.Closed;
    yield;
  }

  private resetLink(): void {
    this.sendCmd = [];
    this.outgoing = [];
    this.window = null;
    this.standbys = this.none();
    this.closes = this.none();
    this.blockFlags = this.none();
    this.playerBlocks = this.none();
    this.blocks = [];
    this.owed = [];
    this.standbySeen = this.closeSeen = this.keysSeen = this.promptOpen = false;
  }
}

function linkPlayer(linkType: number): Uint8Array {
  const block = new Uint8Array(60);
  const magic = Array.from(MAGIC, (c) => c.charCodeAt(0));
  block.set(magic, 0);
  block.set(magic, 44);
  block.set([0x03, 0x40, 0x00, 0x80], 16);
  block.set([0xc7, 0xbb, 0xd3, 0xff], 24); // MAY
  block.set([linkType & 0xff, linkType >> 8], 36);
  block[42] = 2;
  return block;
}
