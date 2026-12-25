// Ruby/Sapphire cable link <-> FireRed/LeafGreen wireless link. The cable side plays player 0
// (the master) to a game that only knows the cable; the wireless side joins the Switch's trade
// room as an FRLG child. Each side sees a partner of its own kind.
//
// Cable side: gameCommand() takes each command the game sends (eight words), nextCommand()
// gives the next one for it, cableReset() marks a fresh cable link.
// Wireless side: boardFrame() takes RFU1 frames from the board; frame() runs once per GBA frame.

import { RfuFrame, RfuType } from './rfu';
import { Words } from './leader';
import { le16, put16 } from './bytes';

enum RfuCmd {
  Mask = 0xff00,
  ReadyCloseLink = 0x5f00,
  ReadyExitStandby = 0x6600,
  SendPlayerIds = 0x7700,
  SendBlockInit = 0x8800,
  SendBlock = 0x8900,
  SendBlockReq = 0xa100,
  SendHeldKeys = 0xbe00,
  Disconnect = 0xed00,
}

export enum LinkCmd {
  SendLinkType = 0x2222,
  ReadyExitStandby = 0x2ffe,
  ReadyCloseLink = 0x5fff,
  ContBlock = 0x8888,
  InitBlock = 0xbbbb,
  SendHeldKeys = 0xcafe,
  SendBlockReq = 0xcccc,
}

enum Lcom {
  Null = 0,
  NiStart = 1,
  Ni = 2,
  NiEnd = 3,
  Uni = 4,
}

const SLOT_BYTES = 14;
const FRAG_BYTES = 12;
const HOST_FRAME_BYTES = 3 + 5 * SLOT_BYTES;
const MAX_FRAGS = 24;
const MAX_BLOCK_BYTES = MAX_FRAGS * FRAG_BYTES;
export const CMD_WORDS = 8;

const LINK_PLAYER_BLOCK_SIZE = 60;
const LP_VERSION_OFFSET = 16;
const LP_TRAINER_ID_OFFSET = 16 + 4;
const LP_NAME_OFFSET = 16 + 8;
/** FRLG: progressFlags, neverRead, progressFlagsCopy */
const LP_PROGRESS_OFFSET = 16 + 0x10;
/** National Dex (0x0F) and a cleared game (0xF0) */
const PROGRESS_CLEARED = 0x11;
/** Emerald: its player is Champion. FireRed/LeafGreen: the Sevii Islands story is done. */
const PROGRESS_LINK_HOENN = 0x10;
const VERSION_EMERALD = 3;
/** RfuGameData compatibility: can link nationally (bit 7), National Dex, game clear, version. */
const COMPAT_CAN_LINK_NATIONALLY = 1 << 7;
const LP_LINK_TYPE_OFFSET = 16 + 0x14;
const LP_BUFFER_SIZE = 200;
const CARD_SIZE = 100;
const CARD_VERSION_OFFSET = 0x38;

const OWNER_FLAG = 0x80;
const CABLE_QUEUE = 96;
const CHILD_QUEUE = 8;
const HELD_BLOCKS = 8;
// The waits below were set for a cable packet every 26 ms (a GB-Link's cable mode before
// firmware 3.0); a link with another pace gives its own (packetMs) and they keep their length.
export const CABLE_PACKET_MS = 26;
const ANNOUNCE_MS = 30 * CABLE_PACKET_MS;
// After the LinkPlayer exchange the game still has to leave its link setup. A block that
// arrives earlier is wiped by its ResetBlockReceivedFlags and the game stays one exchange behind.
const SESSION_SETTLE_MS = 150 * CABLE_PACKET_MS;
const CARD_WAIT_MS = 15 * CABLE_PACKET_MS;
const CARD_RETRY_MS = 10 * CABLE_PACKET_MS;
const BARRIER_EMITS = 6;
const INITIATE_TIMEOUT = 600;
const IDLE_TIMEOUT = 90;
const HOST_SILENT_FRAMES = 600;
// The Switch reports held keys once per frame, the cable carries one per packet, so each
// packet stands for the Switch frames that passed meanwhile. Measured over this many
// packets; the backlog is held under HOST_KEY_LAG frames.
const KEY_RATE_WINDOW = 40;
const HOST_KEY_LAG = 12;

enum Air {
  Search = 0,
  Connecting = 1,
  Ni = 2,
  Uni = 3,
}

/** Union-room activities, from the link type the game opens its Cable Club link with. */
export enum Activity {
  BattleSingle = 1,
  BattleDouble = 2,
  Trade = 4,
}

enum LinkType {
  SingleBattle = 0x2233,
  DoubleBattle = 0x2244,
  Battle = 0x2211,
  TradeSetup = 0x1133,
}

// holdJoin: how long the other GBA's LinkPlayer has before the Switch's goes first.
// Another page sends its own only once it has this one; a GBA sends at once.
const LP_EARLY_MS = 20 * CABLE_PACKET_MS;
const LP_ID_OFFSET = 16 + 0x18;
/** struct LinkPlayer, as the Switch sends it at a battle's start */
const LINK_PLAYER_SIZE = 28;
/** Frames the picked room has to show up in after the first group the board offers: older board firmware offers all three. */
const ROOM_SETTLE_FRAMES = 120;

/**
 * Colosseum: in the room, the game closing its link for the battle, in the battle, and the
 * game closing it again after the battle.
 */
enum Battle {
  Room,
  Starting,
  Fighting,
  Returning,
}

enum Expect {
  None,
  LinkPlayer,
  Pull,
  Card,
}

enum Bar {
  Idle,
  Standby,
  Close,
}

enum Purpose {
  None,
  Round0,
  GameStandby,
  GameClose,
  ExitClose,
  Battle,
}

enum SendState {
  Init,
  Stream,
  Hold,
  Done,
}

const KEY_EMPTY = 0x11;
const KEY_EXIT_ROOM = 0x17;
const KEY_QUEUE = 48;

const MAGIC = Array.from('GameFreak inc.', (c) => c.charCodeAt(0));

function fragCount(bytes: number): number { return Math.max(1, Math.ceil(bytes / FRAG_BYTES)); }

/** Block sizes by fragment count; the counts the cable club and trade menu use are unique. */
export function sizeFromCount(count: number): number {
  switch (count) {
    case 17: return 200;
    case 9: return 100;
    case 19: return 220;
    case 4: return 40;
    case 2: return 20;
  }
  return count * FRAG_BYTES;
}

export function sizeFromRequest(type: number): number {
  switch (type) {
    case 2: return 100;
    case 3: return 220;
    case 4: return 40;
  }
  return 200;
}

/**
 * The Switch's key reports as runs of one code, played back by time: each cable packet takes
 * `step` frames' worth. Every run is played at least once, so a single-frame press is never lost.
 */
export class KeyRuns {
  runs: { code: number; count: number }[] = [];

  push(code: number): void {
    const last = this.runs.at(-1);
    if (last && last.code === code) last.count++;
    else this.runs.push({ code, count: 1 });
    if (this.runs.length > KEY_QUEUE) this.runs.shift();
  }

  get frames(): number { return this.runs.reduce((sum, run) => sum + run.count, 0); }

  pop(step: number): number {
    const head = this.runs[0];
    if (!head) return KEY_EMPTY;
    const backlog = this.frames;
    if (backlog > HOST_KEY_LAG) step += (backlog - HOST_KEY_LAG) / 4;
    head.count -= step;
    if (head.count <= 0) {
      this.runs.shift();
      // The overshoot shortens the next run, which still plays at least once.
      if (this.runs.length) this.runs[0].count = Math.max(this.runs[0].count + head.count, 0.01);
    }
    return head.code;
  }

  clear(): void { this.runs = []; }
}

export class KeyQueue {
  private codes: number[] = [];

  push(code: number): void {
    if (this.codes.length >= KEY_QUEUE) this.codes.shift();
    this.codes.push(code);
  }

  pop(): number { return this.codes.shift() ?? KEY_EMPTY; }
  get count(): number { return this.codes.length; }
  clear(): void { this.codes = []; }
}

const REPAIR_QUIET_FRAMES = 30;
const REPAIRS = 3;
const REQUEST_FRAGMENTS = [17, 17, 9, 19, 4];
/** Frames a repair's repeat may still come after the block came whole. */
const REPEAT_FRAMES = 120;
// A request's type by its block's fragments (17 is the LinkPlayer's or a party part's,
// told apart by the pull), and the frames between a request and the leader's own block.
const REQUEST_TYPES: Record<number, number> = { 17: 1, 9: 2, 19: 3, 4: 4 };
const PULL_WITH_BLOCK_FRAMES = 8;
const repairType = (count: number): number | null => [4, 2, 1, 3].find((type) => REQUEST_FRAGMENTS[type] >= count) ?? null;
/** The fragments of the request a repair asks with, undefined when there is none. */
const repairFragments = (count: number): number | undefined => {
  const type = repairType(count);
  return type === null ? undefined : REQUEST_FRAGMENTS[type];
};

interface Recv {
  count: number;
  flags: number;
  receiving: boolean;
  done: boolean;
  lastIndex: number;
  buf: Uint8Array;
  heardAt: number;
  repairs: number;
  need: number;
}

function newRecv(): Recv {
  return { count: 0, flags: 0, receiving: false, done: false, lastIndex: -1, buf: new Uint8Array(MAX_BLOCK_BYTES), heardAt: 0, repairs: 0, need: 0 };
}

function recvInit(r: Recv, count: number): void {
  if (count === 0 || count > MAX_FRAGS) return;
  // The repeat a repair asked for keeps the fragments already here.
  if (r.receiving && !r.done && r.repairs && count === repairFragments(r.need)) { r.count = count; return; }
  // A repeated INIT of the block being received keeps its fragments; the game repeats one
  // only before the fragments, so an INIT after some is the next block, of the same size.
  if (!r.receiving || r.done || count !== r.count || r.flags) {
    Object.assign(r, newRecv());
    r.count = count;
    r.receiving = true;
  }
}

function recvBlock(r: Recv, index: number, slot: Uint8Array): boolean {
  if (!r.receiving || index >= r.count) return false;
  const need = r.need || r.count;
  if (r.repairs && index >= need) return false;
  // A repeat that differs from a fragment already here is another block: start it over.
  if (r.repairs && r.flags & (1 << index) && slot.subarray(2, 2 + FRAG_BYTES).some((b, i) => b !== r.buf[index * FRAG_BYTES + i])) r.flags = 0;
  const wasDone = r.done;
  r.lastIndex = index;
  r.flags = (r.flags | (1 << index)) >>> 0;
  r.buf.set(slot.subarray(2, 2 + FRAG_BYTES), index * FRAG_BYTES);
  if (r.flags === ((1 << need) - 1) >>> 0) r.done = true;
  return r.done && !wasDone;
}

/** True when the fragment completed the block. */
function feedRecv(r: Recv, words: Words, slot: Uint8Array): boolean {
  const op = words[0] & RfuCmd.Mask;
  if (op === RfuCmd.SendBlockInit) recvInit(r, words[1]);
  else if (op === RfuCmd.SendBlock) return recvBlock(r, words[0] & 0x1f, slot);
  return false;
}

interface Send {
  active: boolean;
  state: SendState;
  count: number;
  index: number;
  initSends: number;
  holdSends: number;
  rr: number;
  data: Uint8Array;
  isLinkPlayer: boolean;
  isCard: boolean;
  isBattleLP: boolean;
}

function newSend(): Send {
  return {
    active: false, state: SendState.Init, count: 0, index: 0, initSends: 0, holdSends: 0, rr: 0,
    data: new Uint8Array(MAX_BLOCK_BYTES), isLinkPlayer: false, isCard: false, isBattleLP: false,
  };
}

function sendStart(s: Send, data: Uint8Array, size: number, isLinkPlayer: boolean): void {
  Object.assign(s, newSend());
  s.active = true;
  s.count = fragCount(size);
  s.data.set(data.subarray(0, size));
  s.isLinkPlayer = isLinkPlayer;
}

function blockWords(s: Send, index: number, words: Words): void {
  words[0] = RfuCmd.SendBlock | (index & 0x1f);
  for (let i = 0; i < 6; i++) words[1 + i] = le16(s.data, index * FRAG_BYTES + i * 2);
}

/**
 * One frame of the child's block sender, paced by the leader's reflection of our fragments.
 * `hold` keeps the last fragment back: the leader moves on once it has our block.
 */
function sendTick(s: Send, ack: Recv, words: Words, hold = false): void {
  words.fill(0);
  if (!s.active) return;
  if (s.state === SendState.Init) {
    s.initSends++;
    // INIT repeats until the reflection shows the leader armed its receive side.
    if (ack.receiving && ack.count === s.count) {
      s.state = SendState.Stream;
      s.index = 0;
    } else {
      words[0] = RfuCmd.SendBlockInit;
      words[1] = s.count;
      words[2] = 1 | OWNER_FLAG;
      return;
    }
  }
  if (s.state === SendState.Stream) {
    const index = s.index;
    if (hold && index >= s.count - 1) return;
    blockWords(s, index, words);
    if (index >= s.count - 1) { s.state = SendState.Hold; s.holdSends = 0; }
    else s.index++;
    return;
  }
  if (s.state === SendState.Hold) {
    s.holdSends++;
    const last = s.count - 1;
    const full = ((1 << s.count) - 1) >>> 0;
    if (ack.lastIndex === last && ack.count === s.count) {
      if (ack.flags === full) { s.state = SendState.Done; s.active = false; return; }
      const missing: number[] = [];
      for (let i = 0; i < s.count; i++) if (!((ack.flags >>> i) & 1)) missing.push(i);
      if (missing.length) {
        s.rr = (s.rr + 1) % missing.length;
        blockWords(s, missing[s.rr], words);
        return;
      }
    }
    blockWords(s, last, words);
  }
}

interface Barrier {
  mode: Bar;
  initiated: boolean;
  hostCount: number;
  localCount: number;
  sinceHost: number;
  sinceInitiate: number;
  burstFor: number;
  burstN: number;
  rounds: number;
  timedOut?: boolean;
}

function newBarrier(): Barrier {
  return { mode: Bar.Idle, initiated: false, hostCount: -1, localCount: 0, sinceHost: 0, sinceInitiate: 0, burstFor: -1, burstN: 0, rounds: 0 };
}

function barrierInitiate(b: Barrier, kind: Bar): void {
  if (b.mode === kind) return;
  b.mode = kind;
  b.initiated = true;
  b.hostCount = -1;
  b.sinceHost = 0;
  b.sinceInitiate = 0;
  b.burstFor = -1;
}

function barrierWant(b: Barrier, words: Words): boolean {
  if (b.mode === Bar.Idle) return false;
  if (b.burstFor !== b.localCount) { b.burstFor = b.localCount; b.burstN = 0; }
  if (b.burstN >= BARRIER_EMITS) return false;
  b.burstN++;
  words.fill(0);
  words[0] = b.mode === Bar.Standby ? RfuCmd.ReadyExitStandby : RfuCmd.ReadyCloseLink;
  words[1] = b.localCount;
  return true;
}

function childLLSF(state: number, n: number, phase: number, ack: number, size: number): number {
  return ((state & 0xf) << 10) | ((ack & 1) << 9) | ((n & 3) << 7) | ((phase & 3) << 5) | (size & 0x1f);
}

interface NiState {
  state: number;
  phase: number;
  n: number[];
  now: number[];
  remain: number;
  src: Uint8Array;
  header: Uint8Array;
}

function newNI(src?: Uint8Array): NiState {
  // NI_START header: data type 1 (game data), payload size 12, data size 26.
  const header = new Uint8Array(7);
  header[0] = 1;
  put16(header, 1, 12);
  header[3] = 26;
  return { state: 0, phase: 0, n: [0, 0, 0, 0], now: [0, 0, 0, 0], remain: 7, src: src ?? new Uint8Array(26), header };
}

const cloneNI = (ni: NiState): NiState => ({ ...ni, n: [...ni.n], now: [...ni.now] });

/**
 * One child NI sub-frame (single pass: the board's link neither loses nor reorders frames).
 * Null once the transfer is finished.
 */
function niNext(ni: NiState): Uint8Array | null {
  const payload = 12;
  if (ni.state === 0) {
    const size = Math.min(ni.remain, payload);
    const out = new Uint8Array(2 + size);
    put16(out, 0, childLLSF(Lcom.NiStart, 1, 0, 0, size));
    out.set(ni.header.subarray(0, size), 2);
    ni.state = 1;
    ni.phase = 0;
    for (let i = 0; i < 4; i++) { ni.n[i] = 1; ni.now[i] = payload * i; }
    ni.remain = 26;
    return out;
  }
  if (ni.state === 1) {
    while (ni.now[ni.phase] >= 26) ni.phase = (ni.phase + 1) % 4;
    const off = ni.now[ni.phase];
    const size = Math.min(26 - off, payload);
    const out = new Uint8Array(2 + size);
    put16(out, 0, childLLSF(Lcom.Ni, ni.n[ni.phase], ni.phase, 0, size));
    out.set(ni.src.subarray(off, off + size), 2);
    ni.remain -= size;
    ni.now[ni.phase] += payload << 2;
    ni.phase = (ni.phase + 1) % 4;
    if (ni.remain <= 0) { ni.state = 2; ni.phase = 0; }
    return out;
  }
  if (ni.state === 2) {
    const out = new Uint8Array(2);
    put16(out, 0, childLLSF(Lcom.NiEnd, 0, 0, 0, 0));
    ni.state = 3;
    return out;
  }
  if (ni.state === 3) {
    const out = new Uint8Array(2);
    put16(out, 0, childLLSF(Lcom.Null, 1, 0, 0, 0));
    ni.state = 4;
    return out;
  }
  return null;
}

const slotIdle = (slot: Uint8Array) => slot.every((b) => b === 0);
/** "CELIO" in the game's charset: the name joined with before the other player is known. */
const PLACEHOLDER_NAME = [0xbd, 0xbf, 0xc6, 0xc3, 0xc9, 0xff];
const VERSION_FIRE_RED = 4;
const slotWords = (slot: Uint8Array): Words => Array.from({ length: 7 }, (_, i) => le16(slot, i * 2));
const activityName = (activity: number) => ['', 'single-battle', 'double-battle', '', 'trade'][activity];

interface ChildBlock {
  data: Uint8Array;
  size: number;
  isLinkPlayer: boolean;
  isCard: boolean;
  isBattleLP?: boolean;
}

export interface CableTranslatorOptions {
  /** send(payload): one child frame for the board (LLSF header and data). */
  send: (payload: Uint8Array) => void;
  /** connect(devid): the board's join. */
  connect: (devid: number) => void;
  /** disconnect(): the board's leave. */
  disconnect: () => void;
  log?: (message: string) => void;
  /**
   * holdJoin (over Celio): the Switch's group is found at once but joined only once the
   * cable opens (cableReset), as "CELIO", in whichever room the Switch opened; the other
   * player is known only after that.
   */
  holdJoin?: boolean;
  packetMs?: number;
  /** The room picked for the link: groups for others are not joined, and a game choosing another is reported. */
  activity?: Activity;
}

export class CableTranslator {
  private readonly sendFrame: (payload: Uint8Array) => void;
  private readonly holdJoin: boolean;
  /** the cable's pace: one nextCommand() per packet */
  private readonly packetMs: number;
  private joinAllowed: boolean;
  /** the Switch's group is open (holdJoin: this side is ready) */
  groupSeen = false;
  /** the rooms the board offers the Switch's room as */
  private readonly roomsSeen = new Set<number>();
  private severalRooms = false;
  /** the leader pulled the other player's LinkPlayer before it came */
  private lpPullWaiting = false;
  private readonly connectRoom: (devid: number) => void;
  private readonly disconnectRoom: () => void;
  private readonly log: (message: string) => void;

  private link = -1;
  private hostId = 0;
  private linkFrames = 0;
  private silentFrames = 0;
  private connectFrames = 0;

  private bar = newBarrier();
  /** the leader's own blocks */
  private rx0 = newRecv();
  /** a block request to send for a block that stopped short */
  private repairType: number | null = null;
  /** the repeat of a repaired block, still to come */
  private repeatDue: { count: number | undefined; data: Uint8Array; until: number } | null = null;
  /** host frame of the leader's last block request */
  private pullAt = -Infinity;
  /** the leader's reflection of ours */
  private rx1 = newRecv();
  private send = newSend();
  private ni = newNI();
  private childQueue: ChildBlock[] = [];
  private lastHostOp = 0;
  private hostFrames = 0;
  private childFrames = 0;
  private tag = 0;
  private keyCount = 0;

  private haveRubyLP = false;
  private haveHostLP = false;
  private readonly rubyLP = new Uint8Array(LINK_PLAYER_BLOCK_SIZE);
  private readonly hostLP = new Uint8Array(LINK_PLAYER_BLOCK_SIZE);
  private lpSentToHost = false;
  private lpSendDone = false;
  private round0Started = false;
  private keysActive = false;
  // Held-key codes are one-frame events, so they travel through queues.
  /** game -> leader */
  private readonly rubyKeys = new KeyQueue();
  /** leader -> game */
  private readonly hostKeys = new KeyRuns();
  /** Switch frames per cable packet */
  private keyStep = 1.5;
  private keyPushes = 0;
  private keyPops = 0;
  private lastHostKeyCount = -1;
  private purpose = Purpose.None;
  private closeRoundsLeft = 0;
  /** closes asked for: the first leaves the room, later ones end the trade menu */
  private closeCount = 0;
  private cancelPending = false;
  private cancelClose = false;
  private cancelReturn = false;
  private cardArmed = false;
  private cardAt = 0;
  private cardRequested = false;
  private haveRubyCard = false;
  private cardQueued = false;
  private cardPullWaiting = false;
  private cardSendDone = false;
  private pendingGameStandby = false;
  private readonly rubyCard = new Uint8Array(CARD_SIZE);
  private exitKeySeen = false;
  private hostClosedSeen = false;
  private roomClosed = false;

  /** What the leader sent while the game's cable link was not ready, held until it is. */
  private held: { data: Uint8Array; size: number }[] = [];
  private pendingPull = -1;

  private cablePackets = 0;
  private readyAt = 0;
  private announced = false;
  private expect = Expect.None;
  private pullType = 0;
  private sessionRubyLP = false;
  /** this side has closed the cable link: blocks wait */
  private linkClosing = false;
  private p0LPDelivered = false;
  private rxSize = 0;
  private rxPos = 0;
  private readonly rxBuf = new Uint8Array(MAX_BLOCK_BYTES);
  private cq: Words[] = [];
  private sessions = 0;
  private lpEarlyWait = 0;
  private battleRoundWhy = '';

  /** the Switch's trade group is not open to Ruby yet */
  hostNotReady = false;
  /** the game was told the link-up failed and is closing */
  private refusing = false;
  /** join even if the Switch's game cannot link nationally */
  bypassNationally = false;
  /** the Switch group to join, from the game's choice */
  private activity: number = Activity.Trade;
  private battleState = Battle.Room;
  /** a standby round for the Switch is due once our blocks are out */
  private battleRound = false;
  /** (linked) wireless link up or down, or hostNotReady changed */
  onLinked: ((linked: boolean) => void) | null = null;
  /** the room picked for the link, null to follow the Switch's */
  private readonly expected: Activity | null;
  private frames = 0;
  /** the picked room was offered */
  private expectedSeen = false;
  /** another room was offered, and the frame it was first */
  private wrongRoom: { room: number; at: number } | null = null;
  /** (room) the Switch leads a group for another room than the picked one */
  onWrongRoom: ((room: number) => void) | null = null;
  /** (linkType) the game chose another room than the picked one */
  onOtherChoice: ((linkType: number) => void) | null = null;

  constructor({ send, connect, disconnect, log = () => {}, holdJoin = false, packetMs = CABLE_PACKET_MS, activity }: CableTranslatorOptions) {
    this.sendFrame = send;
    this.holdJoin = holdJoin;
    this.packetMs = packetMs;
    this.joinAllowed = !holdJoin;
    this.connectRoom = connect;
    this.disconnectRoom = disconnect;
    this.log = log;
    this.expected = activity ?? null;
    if (activity !== undefined) this.activity = activity;
  }

  get linked(): boolean { return this.link === Air.Uni; }
  // holdJoin: ready once the Switch's group is open; with a board that offers several, as
  // before (joined once the other player's room is known).
  get readyToLink(): boolean { return this.groupSeen || this.severalRooms; }
  /** The cable game's version (Ruby 2, Sapphire 1, Emerald 3, FireRed 4, LeafGreen 5). */
  get gameVersion(): number { return this.rubyLP[LP_VERSION_OFFSET]; }
  // Ruby and Sapphire have no wireless and are shown to the Switch as an Emerald; the
  // other games as themselves.
  get dressed(): boolean { return this.gameVersion === 1 || this.gameVersion === 2; }
  get battle(): boolean { return this.activity !== Activity.Trade; }
  /** Battle blocks are self-describing and padded to 4 bytes: pass whole fragments. */
  get battleBlocks(): boolean { return this.battle && this.battleState !== Battle.Room; }
  get joined(): boolean { return this.link >= Air.Connecting; }

  // ---- cable queue

  private cablePush(cmd: Words): void {
    if (this.cq.length >= CABLE_QUEUE) { this.log(`cable queue full, command ${hex(cmd[0])} dropped`); return; }
    this.cq.push(cmd);
  }

  private cablePushCmd(c0: number, c1: number, c2: number): void {
    // Once this side has closed the link, blocks wait for the next one.
    if (c0 === LinkCmd.ReadyCloseLink) this.linkClosing = true;
    this.cablePush([c0, c1, c2, 0, 0, 0, 0, 0]);
  }

  /** A block for the game as player 0: INIT_BLOCK, then CONT_BLOCK chunks of seven words. */
  private cablePushBlock(data: Uint8Array, size: number): void {
    this.cablePushCmd(LinkCmd.InitBlock, size, 0 + 128);
    for (let pos = 0; pos < size; pos += (CMD_WORDS - 1) * 2) {
      const cmd = [LinkCmd.ContBlock, 0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < CMD_WORDS - 1; i++) {
        const at = pos + i * 2;
        const lo = at < size ? data[at] : 0;
        const hi = at + 1 < size ? data[at + 1] : 0;
        cmd[1 + i] = lo | (hi << 8);
      }
      this.cablePush(cmd);
    }
  }

  // ---- translator

  private childQueuePush(data: Uint8Array, size: number, isLinkPlayer: boolean, isCard = false): void {
    if (this.childQueue.length >= CHILD_QUEUE || size > MAX_BLOCK_BYTES) { this.log(`child block queue full, ${size} bytes dropped`); return; }
    const block = new Uint8Array(MAX_BLOCK_BYTES);
    block.set(data.subarray(0, size));
    this.childQueue.push({ data: block, size, isLinkPlayer, isCard });
  }

  /**
   * The game's LinkPlayer as an Emerald with link type 0, what a wireless link uses. FRLG
   * reads progress flags where Ruby's longer name field ends (Ruby fills those bytes with its
   * gender and trainer id): they claim the National Dex and a cleared game, so the Switch
   * lets any Pokémon go to Ruby, as it does for a real Ruby.
   */
  private buildLinkPlayerForHost(): Uint8Array {
    const out = new Uint8Array(LP_BUFFER_SIZE);
    out.set(this.rubyLP);
    if (this.dressed) {
      put16(out, LP_VERSION_OFFSET, 0x4000 | VERSION_EMERALD);
      out[LP_PROGRESS_OFFSET] = PROGRESS_CLEARED;
      out[LP_PROGRESS_OFFSET + 1] = 0;
      out[LP_PROGRESS_OFFSET + 2] = PROGRESS_CLEARED;
    }
    out.fill(0, LP_LINK_TYPE_OFFSET, LP_LINK_TYPE_OFFSET + 4);
    return out;
  }

  /**
   * The leader's LinkPlayer with the game's own link type: the cable club accepts the
   * exchange only when every player reports the same one.
   * early: before the other GBA's, with the link type of the Switch's room and the first spot.
   */
  private deliverLinkPlayerToGame(early = false): void {
    if (!this.haveHostLP || this.p0LPDelivered || (!this.sessionRubyLP && !early)) return;
    const block = this.hostLP.slice();
    if (early) {
      const type = this.activity === Activity.BattleSingle ? LinkType.SingleBattle
        : this.activity === Activity.BattleDouble ? LinkType.DoubleBattle : LinkType.TradeSetup;
      put16(block, LP_LINK_TYPE_OFFSET, type);
      put16(block, LP_LINK_TYPE_OFFSET + 2, 0);
      if (this.battle) block[LP_ID_OFFSET] = 0;
      this.log('the Switch\'s LinkPlayer goes to the other GBA first');
    } else {
      block.set(this.rubyLP.subarray(LP_LINK_TYPE_OFFSET, LP_LINK_TYPE_OFFSET + 4), LP_LINK_TYPE_OFFSET);
    }
    // Emerald's cable club trades with a FireRed/LeafGreen player only when its own is
    // Champion and the other has finished the Sevii Islands story. With the bypass on, a
    // Champion's game gets the Switch player with that progress; any other gets the Switch
    // player as another Emerald, which it does not check (and draws as one).
    if (!early && this.bypassNationally && this.gameVersion === VERSION_EMERALD) {
      if (this.rubyLP[LP_PROGRESS_OFFSET] & PROGRESS_LINK_HOENN) {
        block[LP_PROGRESS_OFFSET] = PROGRESS_CLEARED;
        block[LP_PROGRESS_OFFSET + 2] = PROGRESS_CLEARED;
      } else {
        put16(block, LP_VERSION_OFFSET, 0x4000 | VERSION_EMERALD);
      }
    }
    // In the Colosseum the id is the spot each player stands on; there are two.
    if (this.battle && !early) block[LP_ID_OFFSET] = this.rubyLP[LP_ID_OFFSET] ^ 1;
    this.cablePushBlock(block, block.length);
    this.p0LPDelivered = true;
    this.readyAt = this.cablePackets + this.packets(SESSION_SETTLE_MS);
    if (!this.cardRequested && !this.roomClosed && this.closeCount === 0 && !this.cancelReturn) {
      this.cardArmed = true;
      this.cardAt = this.cablePackets + this.packets(CARD_WAIT_MS);
    }
    if (this.battleState === Battle.Returning) {
      // Back in the Colosseum after a battle: keys without a standby from the game; the
      // Switch has one of its own before its keys resume.
      this.battleState = Battle.Room;
      this.exitKeySeen = false;
      this.hostKeys.clear();
      this.keysActive = true;
      this.dueRound('back in the Colosseum');
      this.log('back in the Colosseum after the battle: keys resume');
    }
    if (this.cancelReturn) {
      // Back in the room after a cancelled trade: the game sends keys without a standby.
      this.cancelReturn = false;
      this.roomClosed = false;
      this.exitKeySeen = false;
      this.keysActive = true;
      this.log('room re-entered after the cancelled trade: keys resume');
    }
    this.log(`leader's LinkPlayer delivered to the game (link type ${hex(le16(block, LP_LINK_TYPE_OFFSET))})`);
  }

  private maybeStartRound0(): void {
    if (this.round0Started || !this.lpSendDone || !this.p0LPDelivered) return;
    this.round0Started = true;
    this.purpose = Purpose.Round0;
    barrierInitiate(this.bar, Bar.Standby);
    this.log(`LinkPlayers exchanged both ways: standby round ${this.bar.localCount}`);
  }

  // Blocks for the game wait while its link is between sessions: from a battle's start until
  // the battle's link is up, and from its end until the room's is.
  private sessionReady(): boolean {
    if (this.battle && (this.battleState === Battle.Starting || this.battleState === Battle.Returning)) return false;
    return !this.linkClosing && this.sessionRubyLP && this.p0LPDelivered && this.cablePackets >= this.readyAt;
  }

  private requestFromGame(type: number): void {
    this.expect = Expect.Pull;
    this.pullType = type;
    this.cablePushCmd(LinkCmd.SendBlockReq, type, 0);
  }

  private releaseHeld(): void {
    if (!this.sessionReady()) return;
    if (this.pendingPull >= 0 && this.expect !== Expect.Pull) {
      this.log(`cable link ready: forwarding the leader's pull of type ${this.pendingPull}`);
      this.requestFromGame(this.pendingPull);
      this.pendingPull = -1;
    }
    for (const h of this.held) {
      this.log(`cable link ready: delivering a held block of ${h.size} bytes`);
      this.cablePushBlock(h.data, h.size);
    }
    this.held = [];
  }

  // The game's card is asked for right after the LinkPlayers, ready for the leader's pull.
  // The game leaves its "awaiting link-up" screen once the leader's own card follows, which
  // the leader sends only after walking into its room.
  private requestEarlyCard(): void {
    if (this.expect !== Expect.None) {
      this.cardArmed = true;
      this.cardAt = this.cablePackets + this.packets(CARD_RETRY_MS);
      return;
    }
    this.cardRequested = true;
    this.expect = Expect.Card;
    this.cablePushCmd(LinkCmd.SendBlockReq, 2, 0);
    this.log('the game\'s trainer card asked for; the leader\'s goes to it when it arrives');
  }

  private queueCard(): void {
    this.childQueuePush(this.rubyCard, CARD_SIZE, false, true);
    this.cardQueued = true;
  }

  // The leader pulled a block. The first pull is the LinkPlayer, already held; any other is
  // forwarded to the game as the cable's request for that block type.
  private hostPull(type: number): void {
    this.pullAt = this.hostFrames;
    this.log(`leader pulls block type ${type}`);
    if (type === 2 && this.cardRequested) {
      if (this.cardQueued) return;
      if (this.haveRubyCard) this.queueCard();
      else this.cardPullWaiting = true;
      return;
    }
    if (!this.lpSentToHost && type <= 1) {
      if (!this.haveRubyLP) {
        if (!this.lpPullWaiting) this.log('the other GBA\'s LinkPlayer goes to the leader when it arrives');
        this.lpPullWaiting = true;
        return;
      }
      this.childQueuePush(this.buildLinkPlayerForHost(), LP_BUFFER_SIZE, true);
      this.lpSentToHost = true;
      return;
    }
    if (this.expect === Expect.Pull || this.pendingPull >= 0) return;
    // The Switch repeats a pull until its block arrives: one answered but not yet streamed
    // is a repeat.
    if (this.childQueue.length || (this.send.active && this.send.state !== SendState.Hold)) return;
    if (!this.sessionReady()) {
      this.pendingPull = type;
      this.log(`cable link not ready: pull of type ${type} held`);
      return;
    }
    this.requestFromGame(type);
  }

  /** A block the leader finished sending. */
  private hostBlock(count: number, data: Uint8Array): void {
    if (this.battle && count === fragCount(LINK_PLAYER_SIZE) && data[1] === 0x40 && data[0] >= 1 && data[0] <= 5) {
      this.hostBattleLinkPlayer(data);
      return;
    }
    const size = this.battleBlocks ? count * FRAG_BYTES : sizeFromCount(count);
    if (count === 17 && !this.haveHostLP && MAGIC.every((c, i) => data[i] === c)) {
      this.hostLP.set(data.subarray(0, LINK_PLAYER_BLOCK_SIZE));
      this.haveHostLP = true;
      this.log(`leader's LinkPlayer received (version ${hex(le16(data, LP_VERSION_OFFSET))})`);
      this.deliverLinkPlayerToGame();
      this.maybeStartRound0();
      return;
    }
    if (this.battleBlocks) {
      this.log(`leader's battle block of ${size} bytes received`);
    } else if (count === 9) {
      // Trainer card: the first 0x38 bytes are the same in every Gen 3 game.
      this.log('leader\'s trainer card received');
    } else if (count === 2) {
      const command = le16(data, 0);
      this.log(`leader's trade-menu block ${hex(command)} received`);
      if (command === 0xeebb) this.cancelPending = true;
    } else {
      this.log(`leader's block of ${size} bytes received`);
    }
    if (!this.sessionReady()) {
      if (this.held.length < HELD_BLOCKS && size <= MAX_BLOCK_BYTES) {
        this.held.push({ data: data.slice(0, size), size });
        this.log(`cable link not ready: block of ${size} bytes held`);
      }
      return;
    }
    this.cablePushBlock(data, size);
  }

  /** A block the game finished sending on the cable. */
  private gameBlock(size: number, data: Uint8Array): void {
    if (this.expect === Expect.LinkPlayer && size >= LINK_PLAYER_BLOCK_SIZE) {
      const first = !this.haveRubyLP;
      this.rubyLP.set(data.subarray(0, LINK_PLAYER_BLOCK_SIZE));
      this.haveRubyLP = true;
      const type = le16(data, LP_LINK_TYPE_OFFSET);
      const chosen = type === LinkType.SingleBattle ? Activity.BattleSingle
        : type === LinkType.DoubleBattle ? Activity.BattleDouble : Activity.Trade;
      if (this.expected !== null && first && chosen !== this.expected) {
        this.log(`the other GBA chose link type ${hex(type)}, not the picked room`);
        this.onOtherChoice?.(type);
        return;
      }
      if (!this.joined) {
        this.hostNotReady = false;   // decided again from the room's next beacon
        if (this.expected === null) this.activity = chosen;
        this.battleState = Battle.Room;
      } else if (this.holdJoin && first) {
        // Joined first: the room is the Switch's, the other player's choice should match.
        this.battleState = Battle.Room;
        if (chosen !== this.activity) this.log(`the other GBA chose link type ${hex(type)} for another room than the Switch's`);
      }
      if (this.battleState === Battle.Starting && le16(data, LP_LINK_TYPE_OFFSET) === LinkType.Battle) {
        this.battleState = Battle.Fighting;
        this.log('the game opened its link for the battle');
      }
      this.sessionRubyLP = true;
      this.expect = Expect.None;
      this.log(`game's LinkPlayer received (version ${hex(le16(data, LP_VERSION_OFFSET))}, link type ${hex(le16(data, LP_LINK_TYPE_OFFSET))})`);
      this.deliverLinkPlayerToGame();
      if (this.lpPullWaiting && !this.lpSentToHost && this.joined) {
        this.lpPullWaiting = false;
        this.childQueuePush(this.buildLinkPlayerForHost(), LP_BUFFER_SIZE, true);
        this.lpSentToHost = true;
      }
      this.maybeStartRound0();
      return;
    }
    if (this.expect === Expect.Card && size >= CARD_SIZE) {
      this.rubyCard.fill(0);
      if (this.dressed) {
        this.rubyCard.set(data.subarray(0, CARD_VERSION_OFFSET));
        this.rubyCard[CARD_VERSION_OFFSET] = VERSION_EMERALD;
      } else {
        this.rubyCard.set(data.subarray(0, CARD_SIZE));
      }
      this.haveRubyCard = true;
      this.expect = Expect.None;
      this.log('game\'s trainer card received');
      if (this.cardPullWaiting) { this.cardPullWaiting = false; this.queueCard(); }
      return;
    }
    const block = new Uint8Array(MAX_BLOCK_BYTES);
    let use = size;
    let card = false;
    if (this.expect === Expect.Pull) {
      card = this.pullType === 2;
      use = sizeFromRequest(this.pullType);
      this.expect = Expect.None;
      this.log(`game answered pull ${this.pullType} with ${size} bytes`);
    }
    block.set(data.subarray(0, Math.min(size, MAX_BLOCK_BYTES)));
    if (card && this.dressed) {
      // Ruby's card is the 0x38-byte RSE layout; the fields after it stay empty.
      block.fill(0, CARD_VERSION_OFFSET);
      block[CARD_VERSION_OFFSET] = VERSION_EMERALD;
    }
    this.childQueuePush(block, use, false);
  }

  private gameStandby(): void {
    if (this.cancelReturn) {
      // The game's standby on returning to the room; the leader's round was part of the exit.
      this.cancelReturn = false;
      this.roomClosed = false;
      this.exitKeySeen = false;
      this.keysActive = true;
      this.log('game standby on re-entering the room: answered here, keys resume');
      this.cablePushCmd(LinkCmd.ReadyExitStandby, 0, 0);
      return;
    }
    if (this.cardRequested && !this.cardSendDone && !this.roomClosed) {
      // A standby and a block never share the wire: wait until the leader has our card.
      this.pendingGameStandby = true;
      this.log('game standby is early: waiting for the leader\'s card pull');
      return;
    }
    this.log(`game standby -> wireless standby round ${this.bar.localCount}`);
    this.purpose = Purpose.GameStandby;
    barrierInitiate(this.bar, Bar.Standby);
  }

  private flushPendingStandby(): void {
    if (this.pendingGameStandby && this.cardSendDone && this.bar.mode === Bar.Idle) {
      this.pendingGameStandby = false;
      this.gameStandby();
    }
  }

  // The Switch's game cannot link with Ruby yet. Ruby has no message for that; a LinkPlayer
  // with another link type makes it say "The link partners appear to have made different
  // selections." and close the link.
  private refuse(): void {
    const block = this.rubyLP.slice();
    put16(block, LP_LINK_TYPE_OFFSET, le16(this.rubyLP, LP_LINK_TYPE_OFFSET) ^ 0xffff);
    block[16 + 0x18] = 0;
    this.cablePushBlock(block, block.length);
    this.p0LPDelivered = true;
    this.refusing = true;
    this.haveRubyLP = false;
    this.log('the Switch\'s game cannot link with Ruby or Sapphire yet: ending the game\'s link-up');
  }

  private gameClose(): void {
    if (this.refusing) {
      this.refusing = false;
      this.cablePushCmd(LinkCmd.ReadyCloseLink, 0, 0);
      return;
    }
    if (this.battle && !(this.exitKeySeen && this.battleState === Battle.Room)) {
      this.battleClose();
      return;
    }
    if (this.exitKeySeen && !this.cancelPending && !this.roomClosed) {
      // Leaving the room: the leader closes rather than standing by.
      this.log('game close after EXIT_ROOM: closing the wireless link');
      this.keysActive = false;
      this.purpose = Purpose.ExitClose;
      if (this.hostClosedSeen) this.exitClosePassed();
      else barrierInitiate(this.bar, Bar.Close);
      return;
    }
    this.log(`game close #${this.closeCount + 1}: wireless standby rounds, then the cable link is answered`);
    this.keysActive = false;
    this.roomClosed = true;
    this.purpose = Purpose.GameClose;
    this.cancelClose = this.cancelPending;
    this.cancelPending = false;
    // The leader's standby rounds around the game's closes alternate: leaving the room two,
    // ending the trade menu for the trade scene one, ending the trade two, and so on.
    this.closeRoundsLeft = this.closeCount % 2 === 0 ? 2 : 1;
    if (this.cancelClose) {
      // Cancelling the trade: exit standby, back to the room, another standby before keys.
      this.closeRoundsLeft = 2;
      this.closeCount = 0;
    } else {
      this.closeCount++;
    }
    barrierInitiate(this.bar, Bar.Standby);
  }

  // The Colosseum. Ruby closes its cable link to start a battle and again after it, and opens
  // a new one each time. The Switch keeps its wireless link: at the start it exchanges
  // LinkPlayers as blocks and runs a standby round, after the battle it runs one standby
  // round, and another once back in the room. Over wireless the child speaks first in a
  // standby round, so those rounds are started here.
  private battleClose(): void {
    this.cablePushCmd(LinkCmd.ReadyCloseLink, 0, 0);
    this.keysActive = false;
    if (this.battleState === Battle.Room || this.battleState === Battle.Starting) {
      this.battleState = Battle.Starting;
      this.log('the game closed its link to start the battle');
    } else {
      this.battleState = Battle.Returning;
      this.dueRound('the battle ended');
      this.log('the game closed its link after the battle');
    }
  }

  // A standby round for the Switch, started once our queued blocks are out: a round and a
  // block never share the link.
  private dueRound(why: string): void {
    this.battleRound = true;
    this.battleRoundWhy = why;
  }

  private startDueRound(): void {
    if (!this.battleRound || this.bar.mode !== Bar.Idle || this.send.active || this.childQueue.length) return;
    this.battleRound = false;
    this.purpose = Purpose.Battle;
    barrierInitiate(this.bar, Bar.Standby);
    this.log(`standby round ${this.bar.localCount} for the Switch: ${this.battleRoundWhy}`);
  }

  // The Switch's LinkPlayer at a battle's start: answered with the game's, as an Emerald on
  // the other spot. A standby round follows once it is out.
  private hostBattleLinkPlayer(data: Uint8Array): void {
    const out = new Uint8Array(LINK_PLAYER_SIZE);
    out.set(this.rubyLP.subarray(16, 16 + LINK_PLAYER_SIZE));
    if (this.dressed) {
      put16(out, 0, 0x4000 | VERSION_EMERALD);
      out[0x10] = PROGRESS_CLEARED;
      out[0x11] = 0;
      out[0x12] = PROGRESS_CLEARED;
    }
    put16(out, 0x14, LinkType.Battle);
    out[0x16] = 0; out[0x17] = 0;
    out[0x18] = data[0x18] ^ 1;
    out[0x19] = 0;
    this.childQueuePush(out, LINK_PLAYER_SIZE, false);
    const queued = this.childQueue.at(-1);
    if (queued) queued.isBattleLP = true;
    if (this.battleState === Battle.Room) this.battleState = Battle.Starting;
    this.keysActive = false;
    this.log(`the Switch started the battle from spot ${data[0x18]}`);
  }

  private exitClosePassed(): void {
    this.log('room exit complete: answering the game, ending the wireless link');
    this.cablePushCmd(LinkCmd.ReadyCloseLink, 0, 0);
    this.disconnectRoom();
    this.resetLink();
    this.setLink(-1);
    this.haveRubyLP = false;   // the next cable club visit starts a new search
    this.groupSeen = false;
    this.roomsSeen.clear();
    this.severalRooms = false;
    this.joinAllowed = !this.holdJoin;
    this.closeCount = 0;
    this.roomClosed = false;
    this.cancelPending = false;
    this.cancelClose = false;
    this.cancelReturn = false;
    this.exitKeySeen = false;
    this.hostClosedSeen = false;
    this.purpose = Purpose.None;
    this.expectedSeen = false;
    this.wrongRoom = null;
  }

  private roundPassed(): void {
    this.log(`standby round passed (count now ${this.bar.localCount})`);
    switch (this.purpose) {
      case Purpose.ExitClose:
        this.exitClosePassed();
        break;
      case Purpose.GameStandby:
        if (!this.roomClosed) this.keysActive = true;
        this.purpose = Purpose.None;
        this.cablePushCmd(LinkCmd.ReadyExitStandby, 0, 0);
        break;
      case Purpose.GameClose:
        if (this.closeRoundsLeft > 1) {
          this.closeRoundsLeft--;
          barrierInitiate(this.bar, Bar.Standby);
        } else {
          this.closeRoundsLeft = 0;
          this.purpose = Purpose.None;
          this.cablePushCmd(LinkCmd.ReadyCloseLink, 0, 0);
          if (this.cancelClose) {
            this.cancelClose = false;
            this.cancelReturn = true;
            this.log('trade cancelled: waiting for the game to re-enter the room');
          }
        }
        break;
      case Purpose.Battle:
        this.purpose = Purpose.None;
        // The Switch reaches its standby when its own screens are done: keep asking.
        if (this.bar.timedOut) this.dueRound('the Switch had not reached it yet');
        break;
      default:
        this.purpose = Purpose.None;
        break;
    }
    this.bar.timedOut = false;
    this.flushPendingStandby();
  }

  // ---- barriers against the leader's words

  /** The leader's standby word. True when a round we started has passed. */
  private barrierHostStandby(count: number): boolean {
    const b = this.bar;
    b.sinceHost = 0;
    const prev = b.hostCount;
    b.hostCount = count;
    if (b.initiated && b.mode === Bar.Standby) {
      if (count === b.localCount) {
        b.localCount++;
        b.rounds++;
        b.mode = Bar.Idle;
        b.initiated = false;
        return true;
      }
      return false;
    }
    if (count < b.localCount) return false;
    if (b.mode !== Bar.Standby) {
      b.mode = Bar.Standby;
      b.initiated = false;
      this.log(`barrier: leader standby count=${count}, mirroring`);
    } else if (prev >= 0 && count !== prev) {
      b.rounds++;
    }
    b.localCount = count;
    b.sinceInitiate = 0;
    return false;
  }

  private barrierHostClose(count: number): void {
    const b = this.bar;
    b.sinceHost = 0;
    b.hostCount = count;
    b.localCount = count;
    if (b.mode !== Bar.Close) {
      b.mode = Bar.Close;
      b.initiated = false;
      this.log(`barrier: leader close count=${count}, mirroring`);
    }
  }

  /** Once per host frame. True when a round ended without the leader's echo. */
  private barrierObserve(sawBarrier: boolean): boolean {
    const b = this.bar;
    if (b.mode === Bar.Close && b.initiated) {
      // Our own close: repeat every 60 frames, give up after 5 seconds.
      if (b.sinceInitiate && b.sinceInitiate % 60 === 0) b.burstN = 0;
      if (++b.sinceInitiate > 300) {
        b.mode = Bar.Idle;
        b.initiated = false;
        this.log('barrier: close unanswered, ending the link anyway');
        return true;
      }
      return false;
    }
    if (b.mode !== Bar.Standby) return false;
    if (sawBarrier) { b.sinceHost = 0; b.sinceInitiate = 0; return false; }
    b.sinceHost++;
    if (b.initiated) {
      // Repeat every 60 frames: the leader listens only once its game reaches the standby.
      if (b.sinceInitiate && b.sinceInitiate % 60 === 0) b.burstN = 0;
      // The Switch can take long to reach it (a trade evolution, the player reading its
      // messages, a slow network between the pages): the round is not passed until it does.
      if (++b.sinceInitiate === INITIATE_TIMEOUT) this.log(`barrier: standby unanswered for ${INITIATE_TIMEOUT} frames, still asking`);
    } else if (b.sinceHost > IDLE_TIMEOUT) {
      b.localCount++;
      b.rounds++;
      b.mode = Bar.Idle;
      this.log(`barrier: leader stopped its standby, round passed (count now ${b.localCount})`);
      return true;
    }
    return false;
  }

  // ---- wireless side

  /**
   * RfuGameData for the NI exchange: the game's trainer as an English Emerald that has
   * finished the game, trading.
   */
  private buildGameData(): Uint8Array {
    const lp = this.rubyLP;
    const out = new Uint8Array(26);
    put16(out, 0, 2);
    out[12] = this.activity | 0x80;
    if (!this.haveRubyLP) {
      // Shown as FireRed so the Switch takes it without its checks for other versions.
      put16(out, 2, 2 | COMPAT_CAN_LINK_NATIONALLY | (1 << 8) | (1 << 9) | (VERSION_FIRE_RED << 10));
      out.set(PLACEHOLDER_NAME, 17);
      return out;
    }
    const version = this.dressed ? VERSION_EMERALD : this.gameVersion;
    put16(out, 2, 2 | COMPAT_CAN_LINK_NATIONALLY | (1 << 8) | (1 << 9) | (version << 10));
    put16(out, 4, le16(lp, LP_TRAINER_ID_OFFSET));
    let i = 0;
    for (; i < 7 && lp[LP_NAME_OFFSET + i] !== 0xff; i++) out[17 + i] = lp[LP_NAME_OFFSET + i];
    out[17 + i] = 0xff;
    return out;
  }

  private airSend(payload: Uint8Array): void {
    this.sendFrame(payload);
    this.childFrames++;
  }

  private setLink(link: number): void {
    const was = this.linked;
    this.link = link;
    if (was !== this.linked) this.onLinked?.(this.linked);
  }

  // Everything that belongs to one wireless link: the Switch player's LinkPlayer and blocks
  // held for the game are never carried into the next.
  private resetLink(): void {
    this.haveHostLP = false;
    this.hostLP.fill(0);
    this.held = [];
    this.pendingPull = -1;
    this.tag = 0;
    this.keyCount = 0;
    this.rx0 = newRecv();
    this.rx1 = newRecv();
    this.repairType = null;
    this.repeatDue = null;
    this.send = newSend();
    this.childQueue = [];
    this.bar = newBarrier();
    this.lpSentToHost = false;
    this.lpSendDone = false;
    this.lpPullWaiting = false;
    this.cardArmed = false;
    this.cardRequested = false;
    this.haveRubyCard = false;
    this.cardQueued = false;
    this.cardPullWaiting = false;
    this.cardSendDone = false;
    this.pendingGameStandby = false;
    this.round0Started = false;
    this.keysActive = false;
    this.battleRound = false;
    this.battleState = Battle.Room;
    this.rubyKeys.clear();
    this.hostKeys.clear();
    this.lastHostKeyCount = -1;
    this.purpose = Purpose.None;
    this.hostFrames = 0;
    this.childFrames = 0;
    this.silentFrames = 0;
  }

  private startSearch(): void {
    this.setLink(Air.Search);
    this.linkFrames = 0;
    this.log(`looking for the Switch's ${activityName(this.activity)} group`);
  }

  /** Frames from the board: room beacons, the join's answer, the Switch's frames. */
  boardFrame({ type, header, frame }: RfuFrame): void {
    if (type === RfuType.Broadcast) {
      if (this.link !== Air.Search) return;
      const occupied = (header >> 16) & 1;
      // RfuGameData: word 3's low byte is the activity (trade = 4).
      const word3 = ((frame[24] << 24) | (frame[25] << 16) | (frame[26] << 8) | frame[27]) >>> 0;
      const room = word3 & 0x7f;
      if (occupied) return;
      if (this.expected !== null) {
        this.watchRoom(room);
        if (room !== this.expected) return;
      } else if (this.holdJoin && !this.haveRubyLP) {
        if (room !== Activity.Trade && room !== Activity.BattleSingle && room !== Activity.BattleDouble) return;
        // A board that cannot tell the Switch's room offers a group for each: the room
        // is then the other player's choice, known once its LinkPlayer comes.
        this.roomsSeen.add(room);
        if (this.roomsSeen.size > 1) {
          if (!this.severalRooms) {
            this.severalRooms = true;
            this.groupSeen = false;
            this.log('the board shows the Switch\'s room as several groups: waiting for the other player\'s choice (update the board\'s firmware)');
            this.onLinked?.(this.linked);
          }
          return;
        }
        this.activity = room;
      } else if (room !== this.activity) return;
      // Emerald joins a FireRed or LeafGreen trade group only once that game can link
      // nationally (its Sevii Islands story is done). A real Ruby and FireRed have the
      // same rule, checked by FireRed.
      const compat = frame[13] | (frame[12] << 8);
      // Only Ruby and Sapphire need this here: they have no check of their own, while
      // Emerald checks in its cable club and FireRed/LeafGreen need nothing.
      const ready = this.battle || !this.dressed || this.bypassNationally || (compat & COMPAT_CAN_LINK_NATIONALLY) !== 0;
      if (ready !== !this.hostNotReady) {
        this.hostNotReady = !ready;
        if (!ready) this.log('the Switch\'s game cannot link with Ruby or Sapphire yet: not joining');
        this.onLinked?.(this.linked);
      }
      if (!ready) return;
      this.hostId = header & 0xffff;
      if (!this.joinAllowed) {
        if (!this.groupSeen) {
          this.groupSeen = true;
          this.log(`the Switch's ${activityName(this.activity)} group ${hex(this.hostId)} is open: ready for the other GBA`);
          this.onLinked?.(this.linked);
        }
        return;
      }
      this.log(`the Switch's group ${hex(this.hostId)} found: joining`);
      this.setLink(Air.Connecting);
      this.linkFrames = 0;
      this.connectFrames = 0;
      this.connectRoom(this.hostId);
      return;
    }
    if (type === RfuType.ConnectAck) {
      if (this.link !== Air.Connecting) return;
      this.log('the Switch let us in: name exchange');
      const src = this.buildGameData();
      this.resetLink();
      this.ni = newNI(src);
      this.setLink(Air.Ni);
      this.linkFrames = 0;
      return;
    }
    if (type === RfuType.Disconnect) {
      this.log('disconnected from the Switch');
      if (this.link === Air.Ni || this.link === Air.Uni) { this.resetLink(); this.startSearch(); }
      return;
    }
    if (type === RfuType.HostSend && (this.link === Air.Ni || this.link === Air.Uni)) {
      const length = Math.min(((frame[8] << 24 | frame[9] << 16 | frame[10] << 8 | frame[11]) >>> 0) & 0x7f, 92);
      if (length === 0) return;
      this.silentFrames = 0;
      this.handleHostFrame(frame.subarray(12, 12 + length));
    }
  }

  /** Notes the rooms the board offers; frame() reports another room once the picked one has not come. */
  private watchRoom(room: number): void {
    if (room === this.expected) this.expectedSeen = true;
    else if (!this.wrongRoom && (room === Activity.Trade || room === Activity.BattleSingle || room === Activity.BattleDouble)) {
      this.wrongRoom = { room, at: this.frames };
    }
  }

  private logHostOp(op: number, words: Words): void {
    if (op === RfuCmd.SendBlock || op === RfuCmd.SendHeldKeys || op === 0) return;
    if (op === this.lastHostOp && op !== RfuCmd.SendBlockReq) return;
    this.lastHostOp = op;
    this.log(`Switch ${words.slice(0, 4).map(hex).join(' ')}`);
  }

  /** The child's slot for this frame; all zero is an idle frame. */
  private chooseSlot(words: Words): void {
    words.fill(0);
    this.startDueRound();
    if (barrierWant(this.bar, words)) return;
    if (this.bar.mode !== Bar.Idle) return;
    if (this.repairType !== null) {
      words[0] = RfuCmd.SendBlockReq;
      words[1] = this.repairType;
      this.repairType = null;
      return;
    }
    if (!this.send.active) {
      const block = this.childQueue.shift();
      if (block) {
        sendStart(this.send, block.data, block.size, block.isLinkPlayer);
        this.send.isCard = block.isCard;
        this.send.isBattleLP = Boolean(block.isBattleLP);
        this.rx1 = newRecv();
        this.log(`sending a block of ${block.size} bytes (${this.send.count} fragments)`);
      }
    }
    if (this.send.active) {
      const wasLP = this.send.isLinkPlayer, wasCard = this.send.isCard;
      // While the leader's own block is short of fragments, ours stays one short too:
      // the leader then cannot move on, and its block can still be asked for again.
      const rx0 = this.rx0;
      sendTick(this.send, this.rx1, words, !this.battleBlocks && rx0.receiving && !rx0.done && rx0.repairs < REPAIRS);
      if (!this.send.active && wasCard) {
        this.cardSendDone = true;
        this.log('trainer card acknowledged by the Switch');
        this.flushPendingStandby();
      } else if (!this.send.active && wasLP) {
        this.lpSendDone = true;
        this.log('LinkPlayer acknowledged by the Switch');
        this.maybeStartRound0();
      } else if (!this.send.active && this.send.isBattleLP) {
        this.log('our LinkPlayer acknowledged by the Switch');
        this.dueRound('the battle starts');
      } else if (!this.send.active) {
        this.log('block acknowledged by the Switch');
      }
      if (words[0]) return;
    }
    if (this.keysActive) {
      words[0] = RfuCmd.SendHeldKeys;
      words[1] = ((this.keyCount++ & 0xff) << 8) | this.rubyKeys.pop();
    }
  }

  private sendUni(words: Words): void {
    const frame = new Uint8Array(2 + SLOT_BYTES);
    if (words[0]) {
      words[0] |= this.tag << 5;
      this.tag = (this.tag + 1) & 7;
    }
    put16(frame, 0, (Lcom.Uni << 10) | SLOT_BYTES);
    for (let i = 0; i < 7; i++) put16(frame, 2 + i * 2, words[i]);
    this.airSend(frame);
  }

  private handleHostFrame(data: Uint8Array): void {
    this.hostFrames++;
    if (data.length < 3) {
      // A bare frame still asks the child to speak; our game data goes first.
      if (this.link === Air.Ni && this.ni.state < 4) {
        const out = niNext(this.ni);
        if (out) this.airSend(out);
      }
      return;
    }
    const header = data[0] | (data[1] << 8) | (data[2] << 16);
    const state = (header >> 14) & 0xf, ack = (header >> 13) & 1, n = (header >> 11) & 3, phase = (header >> 9) & 3;

    if (state !== Lcom.Uni) {
      // The leader's own NI transfer: acknowledge each sub-frame by mirroring it.
      if (this.link !== Air.Ni) return;
      let out: Uint8Array | null = null;
      if (this.ni.state < 4) {
        out = niNext(this.ni);
      } else if (!ack && (state === Lcom.NiStart || state === Lcom.Ni || state === Lcom.NiEnd)) {
        out = new Uint8Array(2);
        put16(out, 0, childLLSF(state, n, phase, 1, 0));
      }
      if (out) this.airSend(out);
      return;
    }

    if (data.length < HOST_FRAME_BYTES) return;
    if (this.link === Air.Ni) {
      if (this.ni.state < 4) return;
      this.setLink(Air.Uni);
      this.log(`linked with the Switch (${this.hostFrames} frames)`);
    }

    // Slot 0 is the leader's own command, slot 1 the reflection of ours.
    const slot0 = data.subarray(3, 3 + SLOT_BYTES);
    const slot1 = data.subarray(3 + SLOT_BYTES, 3 + 2 * SLOT_BYTES);
    let sawBarrier = false;
    if (!slotIdle(slot0)) {
      const words0 = slotWords(slot0);
      const op = words0[0] & RfuCmd.Mask;
      this.logHostOp(op, words0);
      switch (op) {
        case RfuCmd.SendBlockReq:
          this.hostPull(words0[1]);
          break;
        case RfuCmd.SendBlockInit:
        case RfuCmd.SendBlock: {
          // The leader's request and its own block go out together, the request once:
          // a block of a request's size with no request just before it is answered
          // as that request (not in a battle, where blocks come unasked).
          if (op === RfuCmd.SendBlockInit && (!this.rx0.receiving || this.rx0.done) && !this.battleBlocks
            && REQUEST_TYPES[words0[1]] !== undefined && this.hostFrames - this.pullAt > PULL_WITH_BLOCK_FRAMES) {
            this.log(`the Switch's block of ${words0[1]} fragments came without its request: answering it`);
            this.hostPull(REQUEST_TYPES[words0[1]]);
          }
          const whole = feedRecv(this.rx0, words0, slot0);
          this.rx0.heardAt = this.hostFrames;
          if (whole) {
            const count = this.rx0.need || this.rx0.count, data = this.rx0.buf.slice(0, count * FRAG_BYTES);
            const repeat = this.repeatDue;
            this.repeatDue = this.rx0.repairs ? { count: repairFragments(count), data, until: this.hostFrames + REPEAT_FRAMES } : null;
            // The repeat a repair asked for, after the block came whole anyway.
            if (repeat && this.hostFrames <= repeat.until && this.rx0.count === repeat.count && !this.rx0.repairs
              && repeat.data.every((b, i) => b === this.rx0.buf[i])) this.repeatDue = null;
            else this.hostBlock(count, this.rx0.buf);
            this.rx0.receiving = false;
            this.rx0.done = false;
            this.rx0.flags = 0;
          }
          break;
        }
        case RfuCmd.SendHeldKeys:
          // The high byte counts the leader's frames; a repeated count is the same event.
          if (this.lastHostKeyCount !== (words0[1] >> 8)) {
            this.lastHostKeyCount = words0[1] >> 8;
            this.pushHostKey(words0[1] & 0xff);
            if ((words0[1] & 0xff) === KEY_EXIT_ROOM) this.exitKeySeen = true;
          }
          break;
        case RfuCmd.ReadyExitStandby:
          sawBarrier = true;
          if (this.barrierHostStandby(words0[1])) this.roundPassed();
          break;
        case RfuCmd.ReadyCloseLink:
          sawBarrier = true;
          this.barrierHostClose(words0[1]);
          this.hostClosedSeen = true;
          if (this.purpose === Purpose.ExitClose) this.exitClosePassed();
          break;
        case RfuCmd.Disconnect:
          this.log('the Switch sent DISCONNECT');
          break;
      }
    }
    if (!slotIdle(slot1)) feedRecv(this.rx1, slotWords(slot1), slot1);
    const rx0 = this.rx0;
    // Not in a battle: its blocks come back to back without a request, and the game
    // ignores SendBlock failing, so a repeat that keeps the leader busy loses its next one.
    if (!this.battleBlocks && rx0.receiving && !rx0.done && repairType(rx0.need || rx0.count) !== null && rx0.repairs < REPAIRS
      && this.hostFrames - rx0.heardAt >= REPAIR_QUIET_FRAMES) {
      rx0.need ||= rx0.count;
      rx0.repairs++;
      rx0.heardAt = this.hostFrames;
      this.repairType = repairType(rx0.need);
      this.log(`the Switch's block of ${rx0.need} fragments stopped short: asking for it again`);
    }
    if (this.barrierObserve(sawBarrier)) this.roundPassed();
    if (this.link !== Air.Uni) return;   // the exit above ended the link

    const out: Words = new Array(7).fill(0);
    this.chooseSlot(out);
    this.sendUni(out);
  }

  private pushHostKey(code: number): void {
    this.hostKeys.push(code);
    if (this.keysActive) this.keyPushes++;
  }

  /** The next key report for the game, one per cable packet. */
  private hostKey(): number {
    if (++this.keyPops >= KEY_RATE_WINDOW) {
      this.keyStep = Math.min(3, Math.max(1, this.keyPushes / this.keyPops));
      this.keyPushes = this.keyPops = 0;
    }
    return this.hostKeys.pop(this.keyStep);
  }

  /** Once per GBA frame. */
  frame(): void {
    this.frames++;
    if (this.wrongRoom && !this.expectedSeen && this.frames - this.wrongRoom.at > ROOM_SETTLE_FRAMES) {
      const { room } = this.wrongRoom;
      this.wrongRoom = null;
      this.log(`the Switch leads a ${activityName(room)} group, not the picked room`);
      this.onWrongRoom?.(room);
    }
    if (this.link < 0 && (this.haveRubyLP || this.holdJoin)) this.startSearch();
    if (this.link === Air.Connecting && ++this.connectFrames > 8 * 60) {
      this.log('the Switch did not answer the join: looking again');
      this.startSearch();
    }
    // The child speaks first after the connect. The Switch sends nothing until it has our
    // game data, so repeat the NI_START every few frames until its first frame (idempotent).
    if (this.link === Air.Ni && this.hostFrames === 0 && this.ni.state === 0 && ++this.linkFrames % 8 === 0) {
      const out = niNext(cloneNI(this.ni));
      if (out) this.airSend(out);
    }
    if (this.link === Air.Ni || this.link === Air.Uni) {
      if (++this.silentFrames > HOST_SILENT_FRAMES) {
        this.log('the Switch went quiet');
        this.resetLink();
        this.disconnectRoom();
        this.startSearch();
      }
    }
  }

  // ---- cable side

  /** The game opened its cable link from scratch. */
  cableReset(): void {
    this.joinAllowed = true;
    this.linkClosing = false;
    this.cablePackets = 0;
    this.readyAt = 0;
    this.announced = false;
    this.expect = Expect.None;
    this.sessionRubyLP = false;
    this.p0LPDelivered = false;
    this.rxSize = 0;
    this.rxPos = 0;
    this.cq = [];
    this.sessions++;
  }

  gameCommand(command: Words): void {
    switch (command[0]) {
      case LinkCmd.InitBlock:
        this.rxSize = command[1] <= MAX_BLOCK_BYTES ? command[1] : 0;
        this.rxPos = 0;
        break;
      case LinkCmd.ContBlock:
        if (this.rxSize) {
          for (let i = 0; i < CMD_WORDS - 1; i++) {
            const at = this.rxPos + i * 2;
            if (at + 1 < this.rxBuf.length) put16(this.rxBuf, at, command[1 + i]);
          }
          this.rxPos += (CMD_WORDS - 1) * 2;
          if (this.rxPos >= this.rxSize) {
            const size = this.rxSize;
            this.rxSize = 0;
            this.gameBlock(size, this.rxBuf);
          }
        }
        break;
      case LinkCmd.SendHeldKeys:
        this.rubyKeys.push(command[1] & 0xff);
        if ((command[1] & 0xff) === KEY_EXIT_ROOM) this.exitKeySeen = true;
        break;
      case LinkCmd.ReadyExitStandby:
        this.gameStandby();
        break;
      case LinkCmd.ReadyCloseLink:
        this.gameClose();
        break;
    }
  }

  /** How many of the cable's packets a wait of ms takes. */
  private packets(ms: number): number { return Math.round(ms / this.packetMs); }

  /** The next command for the game, or null for none this packet. */
  nextCommand(): Words | null {
    this.cablePackets++;
    if (this.hostNotReady && this.sessionRubyLP && !this.p0LPDelivered && !this.joined) this.refuse();
    if (this.held.length || this.pendingPull >= 0) this.releaseHeld();
    if (this.cardArmed && this.cablePackets >= this.cardAt) {
      this.cardArmed = false;
      this.requestEarlyCard();
    }
    if (!this.announced && this.cablePackets > this.packets(ANNOUNCE_MS)) {
      // The master asks for the player data exchange.
      this.announced = true;
      this.expect = Expect.LinkPlayer;
      this.lpEarlyWait = 0;
      return [LinkCmd.SendLinkType, 0x1133, 0, 0, 0, 0, 0, 0];
    }
    if (this.holdJoin && this.expect === Expect.LinkPlayer && this.haveHostLP && !this.sessionRubyLP && !this.p0LPDelivered
      && ++this.lpEarlyWait > this.packets(LP_EARLY_MS)) this.deliverLinkPlayerToGame(true);
    const queued = this.cq.shift();
    if (queued) return queued;
    if (this.keysActive) return [LinkCmd.SendHeldKeys, this.hostKey(), 0, 0, 0, 0, 0, 0];
    return null;
  }
}

function hex(v: number): string { return (v & 0xffff).toString(16).padStart(4, '0'); }
