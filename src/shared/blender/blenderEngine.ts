import { BlenderScore, GAME_SEAT } from './blenderPlayer';

/** The Game Boy Advance's frames per second. */
export const FRAME_RATE = 59.7275;
/** One turn of the arrow: 0 is up, and it turns counter-clockwise. */
const TURN = 0x10000;
/** Where the arrow starts: on the right with two or three players, at the top with four. */
export const startPosition = (players: number) => (players < 4 ? 0xc000 : 0);
const MIN_SPEED = 0x80;
/** From this speed on only the best hits accelerate, and they shake the screen. */
const FAST_SPEED = 1500;
const SLOWDOWN_FRAMES = 6;
export const MAX_PROGRESS = 1000;
const MAX_MISSES = 999;

/** The players' places by seat, for two, three and four players: 0 top left, 1 top right, 2 bottom left, 3 bottom right. */
const SEAT_SLOTS = [[1, 2], [1, 2, 3], [0, 1, 2, 3]];
export const slotOf = (seat: number, players: number) => SEAT_SLOTS[players - 2][seat];

/** Where the arrow points at the middle of each place's marker. */
const MARKERS = [0x2000, 0xe000, 0x6000, 0xa000];

/** The game's own press comes back to it through the cable: it counts this many frames later. */
export const GAME_PRESS_DELAY = 2;
/**
 * A simulated player's press counts on the game this many frames of our clock after it was sent: measured with the
 * emulator's link adapter. Nothing on the cable tells; over USB it may take a frame or two longer. Too high or too low,
 * our arrow and the game's drift apart by up to 1 degree per frame with every hit.
 */
export const PLAYER_PRESS_DELAY = 4;

/** The clock runs at most this many frames past the last one the game reported: then the game has paused. */
const MAX_AHEAD = 60;
/** Behind by more than this the clock jumps, after the tab was in the background. */
const MAX_BEHIND = 60;
/** A simulated player that is this many frames late, after a jump of the clock, lets the marker pass. */
const MAX_LATE = 10;
/** How many frames the clock takes to make up for being off. */
const CORRECTION_FRAMES = 30;
/** How much one of the game's reports counts, which come more or less late. */
const CLOCK_WEIGHT = 0.15;

export interface HitCounts {
  best: number;
  good: number;
  miss: number;
}

interface Hit {
  frame: number;
  seat: number;
  score: BlenderScore;
}

/** A simulated player's press, to be sent now. */
export interface Press {
  seat: number;
  /** Where it counts: when the arrow is at the marker. */
  frame: number;
}

/** The blender after a number of frames. */
interface BlenderState {
  frame: number;
  arrow: number;
  speed: number;
  slowdownTimer: number;
  progress: number;
  /** What the progress bar shows. It follows the progress and ends the game. */
  shownProgress: number;
  maxRpm: number;
  /** The frame the game ended at. */
  endFrame: number | null;
  hits: HitCounts[];
}

/** The seats from best to worst, as the games rank them. With the same hits the lower seat stays ahead. */
export function rankSeats(hits: readonly HitCounts[]): number[] {
  const points = hits.map(({ best, good, miss }) => 1000000 * best + 1000 * good + 1000 - miss);
  return hits.map((_, seat) => seat).sort((a, b) => points[b] - points[a]);
}

/** Revolutions per minute, x 100. */
export function speedToRpm(speed: number): number {
  return Math.floor((speed * 360000) / TURN);
}

function initialState(players: number): BlenderState {
  return {
    frame: 0,
    arrow: startPosition(players),
    speed: MIN_SPEED,
    slowdownTimer: 0,
    progress: 0,
    shownProgress: 0,
    maxRpm: 0,
    endFrame: null,
    hits: Array.from({ length: players }, () => ({ best: 0, good: 0, miss: 0 })),
  };
}

function applyHit(state: BlenderState, { seat, score }: Hit): void {
  const hits = state.hits[seat];
  const players = state.hits.length;
  switch (score) {
    case BlenderScore.Best:
      state.speed += Math.trunc((state.speed < FAST_SPEED ? 384 : 128) / players);
      state.progress = Math.min(MAX_PROGRESS, state.progress + Math.trunc(state.speed / 55));
      hits.best++;
      break;
    case BlenderScore.Good:
      if (state.speed < FAST_SPEED) state.speed += Math.trunc(256 / players);
      state.progress += Math.trunc(state.speed / 70);
      hits.good++;
      break;
    case BlenderScore.Miss:
      state.speed = Math.max(MIN_SPEED, state.speed - Math.trunc(256 / players));
      hits.miss = Math.min(MAX_MISSES, hits.miss + 1);
      break;
  }
}

/** One frame of the games' blender, in their order. */
function step(state: BlenderState, hits: readonly Hit[]): void {
  state.frame++;
  state.arrow = (state.arrow + state.speed) % TURN;

  if (state.endFrame !== null) {
    // The first frame after the end still turns at full speed
    if (state.frame > state.endFrame + 1) state.speed = Math.max(0, state.speed - 32);
    return;
  }

  if (++state.slowdownTimer >= SLOWDOWN_FRAMES) {
    if (state.speed > MIN_SPEED) state.speed--;
    state.slowdownTimer = 0;
  }
  for (const hit of hits) applyHit(state, hit);
  if (state.shownProgress < state.progress) state.shownProgress += 2;
  state.maxRpm = Math.max(state.maxRpm, speedToRpm(state.speed));
  if (state.shownProgress >= MAX_PROGRESS) {
    state.progress = MAX_PROGRESS;
    state.endFrame = state.frame;
  }
}

/**
 * The game's blender, calculated along with it: the cable only carries the presses. Counts the game's frames on a
 * clock of its own, which the frames the game reports correct gently.
 *
 * The arrow only stays the game's if every hit counts at the frame it counts there. A hit of the game's player arrives
 * later than that, so it goes into the past: the blender is calculated again from its start, which even for a long game
 * takes no time worth mentioning. Where that moves the arrow, the difference is worked off over the next frames.
 *
 * It also plays the simulated players, who hit perfectly: they press ahead of time, so that it counts on the game when
 * the arrow is at the middle of their marker.
 *
 * All times are performance.now().
 */
export class BlenderEngine {
  private state: BlenderState;
  /** Ordered by frame and seat, as the game applies them. */
  private readonly hits: Hit[] = [];
  /** The first hit that hasn't counted yet. */
  private nextHit = 0;
  /** How far the shown arrow has turned since the start, over all its turns. */
  private turned = 0;
  /** Up to where the simulated players have looked for their markers, counted like turned. */
  private aimed = 0;

  /** The clock, in the game's frames. */
  private clockFrame = 0;
  private lastTime: number;
  private gameFrame = 0;
  /** How many frames the game is ahead of the clock, smoothed. */
  private clockError = 0;

  /** How far the shown arrow is ahead of the calculated one. */
  private arrowOffset = 0;
  /** Where the blending was cut off: the game had its result before we got there. */
  private cutOff: number | null = null;

  constructor(now: number, private readonly players: number) {
    this.state = initialState(players);
    this.lastTime = now;
  }

  get frame(): number {
    return this.state.frame;
  }

  /** The arrow as the page shows it. */
  get arrow(): number {
    return (this.state.arrow + this.arrowOffset + TURN) % TURN;
  }

  get speed(): number {
    return this.state.speed;
  }

  get rpm(): number {
    return speedToRpm(this.state.speed);
  }

  get maxRpm(): number {
    return this.state.maxRpm;
  }

  get shownProgress(): number {
    return this.state.shownProgress;
  }

  get endFrame(): number | null {
    return this.state.endFrame;
  }

  get stopped(): boolean {
    return this.state.speed === 0;
  }

  /** A best hit shakes the screen now. */
  get fast(): boolean {
    return this.state.speed >= FAST_SPEED;
  }

  /** The hits that counted so far, by seat. */
  get hitCounts(): readonly HitCounts[] {
    return this.state.hits;
  }

  /** Turns the blender on to now. Returns what the simulated players press meanwhile. */
  advance(now: number): Press[] {
    this.tick(now);
    const presses: Press[] = [];
    while (this.state.frame < Math.floor(this.clockFrame)) {
      const before = this.arrow;
      this.step(this.state);
      // Never against the arrow's direction, and never faster than it can be made up for unseen
      const most = this.state.speed >> 2;
      this.arrowOffset -= Math.max(-most, Math.min(most, this.arrowOffset));
      this.turned += (this.arrow - before + TURN) % TURN;
      presses.push(...this.simulatePresses());
    }
    return presses;
  }

  private simulatePresses(): Press[] {
    if (this.state.endFrame !== null) return [];
    // A press of the game's player can put the arrow further back than it was expected to be: no second press at the
    // same marker then
    const from = this.aimed;
    const to = this.aim();
    if (to === null || to <= from) return [];
    this.aimed = to;
    const now = Math.floor(this.clockFrame);
    if (now - this.state.frame > MAX_LATE) return [];

    const presses: Press[] = [];
    const start = startPosition(this.players);
    for (let seat = GAME_SEAT + 1; seat < this.players; seat++) {
      const marker = (MARKERS[slotOf(seat, this.players)] - start + TURN) % TURN;
      if (Math.floor((to - marker) / TURN) <= Math.floor((from - marker) / TURN)) continue;
      const press = { seat, frame: now + PLAYER_PRESS_DELAY };
      this.addHit({ ...press, score: BlenderScore.Best });
      presses.push(press);
    }
    return presses;
  }

  /**
   * Up to where a press sent now is the closest one to a marker: how far the arrow will have turned when it counts, and
   * half a frame on. Null when the blending is over by then.
   */
  private aim(): number | null {
    const state = { ...this.state, hits: this.state.hits.map((hits) => ({ ...hits })) };
    let turned = this.turned - this.arrowOffset;
    for (let i = 0; i < PLAYER_PRESS_DELAY; i++) {
      turned += state.speed;
      step(state, this.hits.filter(({ frame }) => frame === state.frame + 1));
    }
    return state.endFrame === null ? turned + state.speed / 2 : null;
  }

  /** The game's arrow has made this many steps. */
  clock(gameFrame: number, now: number): void {
    this.tick(now);
    // Emerald reports on while its blender slows down
    if (this.state.endFrame !== null) return;
    const first = this.gameFrame === 0;
    this.gameFrame = Math.max(this.gameFrame, gameFrame);
    const error = gameFrame - this.clockFrame;
    if (error > MAX_BEHIND || (first && error > 0)) {
      this.clockFrame = gameFrame;
      this.clockError = 0;
    } else {
      this.clockError += (error - this.clockError) * CLOCK_WEIGHT;
    }
  }

  /** The game's player pressed at this frame. False when that was too late to count. */
  gamePressed(score: BlenderScore, gameFrame: number): boolean {
    const frame = gameFrame + GAME_PRESS_DELAY;
    if (this.state.endFrame !== null && frame > this.state.endFrame) return false;
    this.addHit({ frame, seat: GAME_SEAT, score });
    return true;
  }

  /** The game is done: the blender stops here if it hasn't already. */
  finish(now: number): void {
    this.advance(now);
    if (this.state.endFrame !== null) return;
    this.cutOff = this.state.frame;
    this.state.endFrame = this.state.frame;
  }

  private tick(now: number): void {
    const elapsed = (Math.max(0, now - this.lastTime) * FRAME_RATE) / 1000;
    this.lastTime = Math.max(this.lastTime, now);
    // After the end the games don't all report on
    if (this.state.endFrame !== null) {
      this.clockFrame += elapsed;
      return;
    }
    // Faster or slower, but never backwards
    const rate = Math.max(0, Math.min(2, 1 + this.clockError / CORRECTION_FRAMES));
    const latest = Math.max(this.clockFrame, this.gameFrame + MAX_AHEAD);
    this.clockFrame = Math.min(latest, this.clockFrame + elapsed * rate);
  }

  private addHit(hit: Hit): void {
    const after = this.hits.findIndex((other) =>
      other.frame > hit.frame || (other.frame === hit.frame && other.seat > hit.seat));
    this.hits.splice(after < 0 ? this.hits.length : after, 0, hit);
    if (hit.frame <= this.state.frame) this.recalculate();
  }

  private recalculate(): void {
    const { frame } = this.state;
    const shown = this.arrow;
    this.state = initialState(this.players);
    this.nextHit = 0;
    while (this.state.frame < frame) this.step(this.state);
    // The shorter way round
    const offset = (shown - this.state.arrow + TURN) % TURN;
    this.arrowOffset = offset >= TURN / 2 ? offset - TURN : offset;
  }

  private step(state: BlenderState): void {
    const first = this.nextHit;
    while (this.hits[this.nextHit]?.frame <= state.frame + 1) this.nextHit++;
    step(state, this.hits.slice(first, this.nextHit));
    if (state.frame === this.cutOff) state.endFrame ??= state.frame;
  }
}
