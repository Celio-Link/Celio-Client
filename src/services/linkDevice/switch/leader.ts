import { RfuFrame, RfuType } from './rfu';
import { le16, put16 } from './bytes';

enum LinkState {
  Null = 0,
  NiStart = 1,
  Ni = 2,
  NiEnd = 3,
  Uni = 4,
}

enum LeaderState {
  Idle,
  Open,
  Naming,
  Answering,
  Linked,
  Closed,
}

const CHILD_SLOT_BIT = 1 << 18;
const SLOT_BYTES = 14;
const UNI_PAYLOAD = 70;
const BEACON_TICKS = 30;
/** ticks before a child's INIT or whole block's last fragment goes back again */
const ECHO_RETRY = 16;
/** the same for the last fragment with fragments missing */
const ECHO_RETRY_MISSING = 48;
export const FRAG_BYTES = 12;

export type Words = number[];

/** The Switch's block being received. */
interface ChildRecv {
  count: number;
  flags: number;
  data: Uint8Array;
  done: boolean;
  initEcho?: number;
  lastEcho?: number;
  wholeEchoed?: boolean;
}

export interface BeaconOptions {
  activity: number;
  name: Uint8Array;
  trainerId?: number;
  compatibility: number;
}

interface RfuLeaderOptions {
  /** send(rfu1Frame): to the board. */
  send: (frame: Uint8Array) => void;
  log?: (message: string) => void;
}

export class RfuLeader {
  private readonly send: (frame: Uint8Array) => void;
  private readonly log: (message: string) => void;
  private readonly devid = 1 + Math.floor(Math.random() * 0xfffe);
  private beacon: Uint8Array | null = null;
  state = LeaderState.Idle;
  private childDevid = 0;
  ticks = 0;
  private childFrames: Uint8Array[] = [];
  private childName: { phase: number; data: Uint8Array }[] = [];
  private nameDone = false;
  /** parent ack of the child's NI, sent until it moves on */
  private niAck: Uint8Array | null = null;
  private recvN = [0, 0, 0, 0];
  private joinStep = 0;
  private idleNull = 0;
  /** the leader's own commands, one per frame */
  private own: Words[] = [];
  /** the child's commands to echo, one a frame */
  private echoes: Words[] = [];
  private childSeq = 0xff;
  /** the child's block being received */
  recv: ChildRecv | null = null;
  /** ticks of the child's last empty frame */
  private childQuietAt = 0;
  /** and of its last command */
  private childBusyAt = -1;
  private keyCount = 0;
  /** () => key code for this frame, or null for none */
  keySource: (() => number | null) | null = null;
  /** (words) each command of the Switch, blocks excepted */
  onCommand: ((words: Words) => void) | null = null;
  /** (count, data) a block the Switch finished sending */
  onBlock: ((count: number, data: Uint8Array) => void) | null = null;
  onJoined: ((childGameData: Uint8Array) => void) | null = null;
  onClosed: (() => void) | null = null;
  /** once per GBA frame */
  onTick: (() => void) | null = null;

  constructor({ send, log = () => {} }: RfuLeaderOptions) {
    this.send = send;
    this.log = log;
  }

  // ---- game level (link_rfu_2.c as the leader)

  playerIds(): void { this.command([0x7700, 2, 0x0001, 0, 0, 0, 0]); }
  request(type: number): void { this.command([0xa100, type, 0, 0, 0, 0, 0]); }
  standby(count: number): void { const words = [0x6600, count, 0, 0, 0, 0, 0]; this.command(words); this.command(words.slice()); }
  closeLink(count: number): void { this.command([0x5f00, count, 0, 0, 0, 0, 0]); }
  // The child closes once its own READY_CLOSE_LINK comes back, which it sends only once:
  // echoed for it, a lost one cannot leave it waiting.
  echoCloseLink(count: number): void { this.echoes.push([0x5f00, count, 0, 0, 0, 0, 0]); }

  /**
   * The leader's block: its INIT on four frames, then each fragment on `repeat` frames in
   * a row, never resent.
   */
  sendBlock(data: Uint8Array, repeat = 1): number {
    const count = Math.max(1, Math.ceil(data.length / FRAG_BYTES));
    for (let i = 0; i < 4; i++) this.command([0x8800, count, 0x80, 0, 0, 0, 0]);
    for (let i = 0; i < count; i++) {
      const words = [0x8900 | i];
      for (let k = 0; k < 6; k++) {
        const at = i * FRAG_BYTES + k * 2;
        words.push((data[at] ?? 0) | ((data[at + 1] ?? 0) << 8));
      }
      for (let r = 0; r < repeat; r++) this.command(words.slice());
    }
    return count;
  }

  /**
   * The Switch's blocks: INIT, then fragments (repeated or resent until our echoes show
   * them all).
   */
  private childBlock(words: Words): void {
    const op = words[0] & 0xff00;
    if (op === 0x8800) {
      const count = words[1];
      if (count < 1 || count > 24) return;
      if (!this.recv || this.recv.done || this.recv.count !== count) this.recv = { count, flags: 0, data: new Uint8Array(count * FRAG_BYTES), done: false };
      return;
    }
    const r = this.recv;
    if (!r || r.done) return;
    const index = words[0] & 0x1f;
    if (index >= r.count) return;
    for (let k = 0; k < 6; k++) { r.data[index * FRAG_BYTES + k * 2] = words[1 + k] & 0xff; r.data[index * FRAG_BYTES + k * 2 + 1] = words[1 + k] >> 8; }
    r.flags = (r.flags | (1 << index)) >>> 0;
    if (r.flags === ((1 << r.count) - 1) >>> 0) {
      r.done = true;
      this.onBlock?.(r.count, r.data.slice());
    }
  }

  get linked(): boolean { return this.state === LeaderState.Linked; }
  /** The child's send queue is empty: its last frame carried no command. */
  get childQuiet(): boolean { return this.childQuietAt > this.childBusyAt; }
  get joined(): boolean {
    return this.state === LeaderState.Naming || this.state === LeaderState.Answering || this.state === LeaderState.Linked;
  }

  /** Opens (or updates) the group the Switch sees. */
  open(beacon: Uint8Array): void {
    this.beacon = beacon;
    if (this.state === LeaderState.Idle || this.state === LeaderState.Closed) this.state = LeaderState.Open;
    this.broadcast();
  }

  private broadcast(): void {
    const beacon = this.beacon;
    if (!beacon) return;
    const body = new Uint8Array(24);
    for (let i = 0; i < 6; i++) {
      const word = (beacon[i * 4] | beacon[i * 4 + 1] << 8 | beacon[i * 4 + 2] << 16 | beacon[i * 4 + 3] << 24) >>> 0;
      body[i * 4] = word >>> 24; body[i * 4 + 1] = (word >>> 16) & 0xff; body[i * 4 + 2] = (word >>> 8) & 0xff; body[i * 4 + 3] = word & 0xff;
    }
    this.send(RfuLeader.rfu1(RfuType.Broadcast, this.devid | (this.state === LeaderState.Open ? 0 : 0xff << 16), body, 36));
  }

  close(): void {
    if (this.childDevid) this.send(RfuLeader.rfu1(RfuType.Disconnect, this.childDevid));
    this.state = LeaderState.Closed;
    this.childDevid = 0;
  }

  /** The leader's command for one frame (seven words); queued, one per frame. */
  command(words: Words): void { this.own.push(words); }
  get queued(): number { return this.own.length; }

  boardFrame({ type, header, frame }: RfuFrame): void {
    if (type === RfuType.ConnectReq) {
      if (this.state !== LeaderState.Open || (header & 0xffff) !== this.devid) { this.send(RfuLeader.rfu1(RfuType.ConnectNack, 0)); return; }
      this.childDevid = 1 + Math.floor(Math.random() * 0xfffe);
      this.state = LeaderState.Naming;
      this.childName = [];
      this.childFrames = [];
      this.nameDone = false;
      this.recvN = [0, 0, 0, 0];
      this.niAck = null;
      this.joinStep = 0;
      this.idleNull = 0;
      this.childSeq = 0xff;
      this.recv = null;
      this.own = [];
      this.echoes = [];
      this.childQuietAt = 0;
      this.childBusyAt = -1;
      this.send(RfuLeader.rfu1(RfuType.ConnectAck, this.childDevid));
      this.log('the Switch joined the group: name exchange');
      this.broadcast();
      return;
    }
    if (type === RfuType.Disconnect) {
      if (!this.childDevid) return;
      this.childDevid = 0;
      this.state = LeaderState.Closed;
      this.log('the Switch left the group');
      this.onClosed?.();
      return;
    }
    if (type === RfuType.ClientSend && this.childDevid) {
      const length = Math.min(frame[8], 92);
      if (length) this.childFrames.push(frame.slice(12, 12 + length));
    }
  }

  /** Once per GBA frame (59.727 Hz). */
  tick(): void {
    this.ticks++;
    this.onTick?.();
    if (this.state === LeaderState.Open && this.ticks % BEACON_TICKS === 0) this.broadcast();
    if (!this.childDevid) return;
    const child = this.childFrames.shift();
    if (child) this.fromChild(child);
    const payload = this.nextFrame();
    const f = RfuLeader.rfu1(RfuType.HostSend, payload.length & 0x7f, null, 104);
    f.set(payload.subarray(0, 92), 12);
    this.send(f);
  }

  /** A child packet may hold several subframes back to back. */
  private fromChild(data: Uint8Array): void {
    for (let o = 0; o + 2 <= data.length;) {
      const h = le16(data, o), size = h & 31;
      if (o + 2 + size > data.length) break;
      const state = (h >> 10) & 15;
      if (state === LinkState.Uni) this.childUni(data.subarray(o + 2, o + 2 + size));
      else this.childNi(h, data.subarray(o + 2, o + 2 + size));
      o += 2 + size;
      if (h === 0) break;
    }
  }

  private childNi(h: number, payload: Uint8Array): void {
    const state = (h >> 10) & 15, ack = (h >> 9) & 1, n = (h >> 7) & 3, phase = (h >> 5) & 3;
    if (ack) {
      // The child acking a step of the join answer.
      const step = RfuLeader.JOIN_OK[this.joinStep];
      if (this.state === LeaderState.Answering && step && step.state === state && step.n === n) {
        if (++this.joinStep === RfuLeader.JOIN_OK.length) { this.idleNull = 2; this.log('the Switch accepted into the group'); }
      }
      return;
    }
    if (this.state !== LeaderState.Naming) return;
    if (state === LinkState.NiStart || state === LinkState.Ni || state === LinkState.NiEnd) {
      if (state === LinkState.Ni && n === ((this.recvN[phase] + 1) & 3)) {
        this.recvN[phase] = n;
        this.childName.push({ phase, data: payload.slice() });
      }
      this.niAck = RfuLeader.parentFrame(state, state === LinkState.NiEnd ? 0 : n, phase, [], true);
      if (state === LinkState.NiEnd) this.nameDone = true;
    } else if (state === LinkState.Null && this.nameDone) {
      // The child finished its name send: answer the join.
      this.state = LeaderState.Answering;
      this.niAck = null;
      this.log('the Switch\'s name is in: admitting it');
    }
  }

  /** The child's game data from its NI windows, in send order. */
  private childGameData(): Uint8Array {
    const out = new Uint8Array(26);
    let at = 0;
    for (const piece of this.childName) { out.set(piece.data.subarray(0, 26 - at), at); at += piece.data.length; if (at >= 26) break; }
    return out;
  }

  private childUni(slot: Uint8Array): void {
    if (this.state === LeaderState.Answering || this.state === LeaderState.Naming) {
      this.state = LeaderState.Linked;
      this.log('linked with the Switch');
      this.onJoined?.(this.childGameData());
    }
    if (slot.length < SLOT_BYTES || slot[1] === 0) { this.childQuietAt = this.ticks; return; }
    this.childBusyAt = this.ticks;
    const seq = slot[0] >> 5;
    const words = Array.from({ length: 7 }, (_, i) => le16(slot, i * 2));
    // The child resends block fragments untagged; they sit outside the sequence.
    const untagged = seq === 0 && (words[0] & 0xff00) === 0x8900 && this.childSeq !== 0xff && this.childSeq !== 7;
    if (!untagged) {
      if (this.childSeq !== 0xff && seq !== ((this.childSeq + 1) & 7)) {
        this.log(`the Switch's command out of order (${seq} after ${this.childSeq})`);
      }
      this.childSeq = seq;
    }
    words[0] &= 0xff1f;
    const op = words[0] & 0xff00;
    if (op === 0x8800 || op === 0x8900) this.childBlock(words);
    if (this.echoWanted(words)) {
      const waiting = this.echoes.at(-1);
      if (!waiting || waiting.some((word, i) => word !== words[i])) this.echoes.push(words);
    }
    if (op !== 0x8800 && op !== 0x8900) this.onCommand?.(words);
  }

  /**
   * Each echo of a block's last fragment makes the child resend every fragment still
   * missing, so echoing every repeat overflows its 40-command send queue. The last fragment
   * goes back when it first arrives and when the block is whole, then only after a pause.
   * INIT goes back once, then only after a pause: a one-fragment block's last fragment
   * shares INIT's index 0.
   */
  private echoWanted(words: Words): boolean {
    const r = this.recv;
    const op = words[0] & 0xff00;
    if (!r || (op === 0x8800 && words[1] !== r.count)) return true;
    if (op === 0x8800) {
      if (r.initEcho !== undefined && this.ticks - r.initEcho < ECHO_RETRY) return false;
      r.initEcho = this.ticks;
      return true;
    }
    if (op !== 0x8900 || (words[0] & 0x1f) !== r.count - 1) return true;
    const wait = r.done ? (r.wholeEchoed ? ECHO_RETRY : 0) : ECHO_RETRY_MISSING;
    if (r.lastEcho !== undefined && this.ticks - r.lastEcho < wait) return false;
    r.lastEcho = this.ticks;
    if (r.done) r.wholeEchoed = true;
    return true;
  }

  private nextFrame(): Uint8Array {
    if (this.state === LeaderState.Naming) return this.niAck ?? Uint8Array.of(0, 0, 0);
    if (this.state === LeaderState.Answering) {
      const step = RfuLeader.JOIN_OK[this.joinStep];
      if (step) return step.frame;
      if (this.idleNull > 0) { this.idleNull--; return RfuLeader.parentFrame(LinkState.Null, 1, 0); }
    }
    return RfuLeader.uniFrame(this.nextOwn(), this.takeEcho());
  }

  /** Queued commands first; otherwise held keys every frame while the game sends them. */
  private nextOwn(): Words | null {
    const queued = this.own.shift();
    if (queued) return queued;
    const code = this.keySource?.();
    if (code === null || code === undefined) return null;
    const words = [0xbe00, (code & 0xff) | ((this.keyCount & 0xff) << 8), 0, 0, 0, 0, 0];
    this.keyCount++;
    return words;
  }

  /**
   * An empty slot 1 reads as index 0, the echo a child waiting on a one-fragment block
   * resends on: it holds a word with no command or index until the block is through.
   */
  private takeEcho(): Words | null {
    const echo = this.echoes.shift();
    if (echo) return echo;
    const r = this.recv;
    if (r?.count === 1 && !(r.wholeEchoed && this.ticks - (r.lastEcho ?? 0) >= ECHO_RETRY)) return [0x00ff, 0, 0, 0, 0, 0, 0];
    return null;
  }

  /** 24-byte librfu game data broadcast: serial, compatibility, trainer id, activity, name. */
  static buildBeacon({ activity, name, trainerId = 0, compatibility }: BeaconOptions): Uint8Array {
    const b = new Uint8Array(24);
    put16(b, 0, 0x0002);
    put16(b, 2, compatibility);
    put16(b, 4, trainerId);
    b[12] = activity & 0x7f;
    b.set(name.subarray(0, 8), 16);
    let sum = 0;
    for (let i = 0; i < 8; i++) sum += b[16 + i] + b[2 + i];
    b[15] = ~sum & 0xff;
    return b;
  }

  private static rfu1(type: RfuType, header: number, payload: Uint8Array | null = null, size = 16): Uint8Array {
    const f = new Uint8Array(size);
    f.set([0x52, 0x46, 0x55, 0x31]);
    const put32 = (at: number, v: number) => { f[at] = v >>> 24; f[at + 1] = (v >>> 16) & 0xff; f[at + 2] = (v >>> 8) & 0xff; f[at + 3] = v & 0xff; };
    put32(4, type);
    put32(8, header >>> 0);
    if (payload) f.set(payload.subarray(0, size - 12), 12);
    return f;
  }

  private static parentHeader(state: LinkState, n: number, phase: number, size: number, ack = false): Uint8Array {
    const h = CHILD_SLOT_BIT | (state << 14) | (ack ? 1 << 13 : 0) | (n << 11) | (phase << 9) | size;
    return Uint8Array.of(h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff);
  }

  private static parentFrame(state: LinkState, n: number, phase: number, payload: number[] = [], ack = false): Uint8Array {
    const out = new Uint8Array(3 + payload.length);
    out.set(RfuLeader.parentHeader(state, n, phase, payload.length, ack));
    out.set(payload, 3);
    return out;
  }

  private static uniFrame(own: Words | null, echo: Words | null): Uint8Array {
    const out = new Uint8Array(3 + UNI_PAYLOAD);
    out.set(RfuLeader.parentHeader(LinkState.Uni, 0, 0, UNI_PAYLOAD));
    if (own) for (let i = 0; i < 7; i++) put16(out, 3 + i * 2, own[i]);
    if (echo) for (let i = 0; i < 7; i++) put16(out, 3 + SLOT_BYTES + i * 2, echo[i]);
    return out;
  }

  // The join answer, sent as the parent's NI data: control block, then the status byte
  // (5 JOIN_GROUP_OK), then END and NULL. Each step repeats until the child acks it.
  private static readonly JOIN_OK = [
    { state: LinkState.NiStart, n: 1, frame: RfuLeader.parentFrame(LinkState.NiStart, 1, 0, [0x00, 0x05, 0x00, 0x01, 0x00]) },
    { state: LinkState.NiStart, n: 2, frame: RfuLeader.parentFrame(LinkState.NiStart, 2, 0, [0x00, 0x00]) },
    { state: LinkState.Ni, n: 1, frame: RfuLeader.parentFrame(LinkState.Ni, 1, 0, [0x05]) },
    { state: LinkState.NiEnd, n: 0, frame: RfuLeader.parentFrame(LinkState.NiEnd, 0, 0, []) },
  ];
}
