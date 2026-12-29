import { Berry } from '../../shared/blender/berries';
import { BlenderEngine, FRAME_RATE, MAX_PROGRESS, Press, slotOf, startPosition } from '../../shared/blender/blenderEngine';
import { BlenderScore, GAME_SEAT } from '../../shared/blender/blenderPlayer';
import { BlenderGraphics, NameColor, SCREEN_HEIGHT, SCREEN_WIDTH } from './blenderGraphics';

const CENTER_X = SCREEN_WIDTH / 2;
const CENTER_Y = SCREEN_HEIGHT / 2;

/** The four players' places. */
interface Slot {
  arrow: { x: number; y: number };
  left: boolean;
  top: boolean;
  name: { x: number; y: number };
}
const SLOTS: readonly Slot[] = [
  { arrow: { x: 72, y: 32 }, left: true, top: true, name: { x: 8, y: 48 } },
  { arrow: { x: 168, y: 32 }, left: false, top: true, name: { x: 176, y: 48 } },
  { arrow: { x: 72, y: 128 }, left: true, top: false, name: { x: 8, y: 96 } },
  { arrow: { x: 168, y: 128 }, left: false, top: false, name: { x: 176, y: 96 } },
];

/** The intro: every player's berry flies in for this long, then come its parts, by the frame each starts at. */
const THROW_FRAMES = 62;
const FALL_START = 1;
const FALL_FRAMES = 44;
const LANDED = FALL_START + FALL_FRAMES;
const LANDING_SHAKE_FRAMES = 20;
const COUNTDOWN_START = LANDED + LANDING_SHAKE_FRAMES + 1;
/** 3, 2, 1 and START: how long each takes to drop in, where it starts, and where it stands before it falls on. */
const COUNTDOWN = [
  { number: 3, drop: 12, from: -16, stop: 72, frames: 56 },
  { number: 2, drop: 14, from: -32, stop: 72, frames: 58 },
  { number: 1, drop: 14, from: -32, stop: 72, frames: 58 },
  { number: null, drop: 12, from: -20, stop: 72, frames: 55 },
];
const COUNTDOWN_HOLD = 21;
/** From the first berry to the end of START. */
export const introFrames = (players: number) => players * THROW_FRAMES + 294;

const FULL_SCALE = 256;
const FALL_SCALE = 80;
const FALL_TURN = 0x5800;

const SYMBOL_FRAMES = 20;
/** The arrow's pictures while it flashes, two frames of the first, five of the second and so on. */
const FLASH = [3, 3, 2, 2, 2, 2, 2, 3, 3, 3];
/** The particles' pictures: 0, 1, 3, 1, 0. */
const PARTICLE = [0, 0, 0, 1, 1, 1, 1, 3, 3, 3, 3, 3, 1, 1, 1, 1, 0, 0, 0];

interface ScoreSymbol {
  start: number;
  slot: Slot;
  score: BlenderScore;
}
interface Particle {
  start: number;
  x: number;
  y: number;
  speedX: number;
  speedY: number;
}
interface Offset {
  x: number;
  y: number;
}

const NO_OFFSET: Offset = { x: 0, y: 0 };
const random = (below: number) => Math.floor(Math.random() * below);
/** The games' shake: anywhere within the range, then back by a pixel a frame. */
const towardsZero = (value: number, steps: number) => Math.sign(value) * Math.max(0, Math.abs(value) - steps);

enum StageMode {
  /** Nobody is blending: the blender stands there. */
  Idle,
  /** Without its center, for the berries to fall in. */
  Open,
  Intro,
  Blending,
}

/**
 * The blender's screen, frame by frame as in the games: the berries fly in, the center falls onto them, 3, 2, 1, START,
 * and then the engine's blender with what the presses show around it. All times are performance.now().
 */
export class BlenderStage {
  private mode = StageMode.Idle;
  private introStart = 0;
  private landingShake: Offset[] = [];
  private berries: readonly Berry[] = [];
  private names: readonly string[] = [];
  private symbols: ScoreSymbol[] = [];
  private particles: Particle[] = [];
  /** The simulated players' presses that don't count yet. */
  private presses: Press[] = [];
  private pressedAt = -Infinity;
  private shake: Offset & { start: number } = { ...NO_OFFSET, start: 0 };
  private changed = true;

  engine: BlenderEngine | null = null;

  /** reducedMotion: the screen doesn't shake. onPress: sends a simulated player's press to the game. */
  constructor(
    private readonly reducedMotion: boolean,
    private readonly onPress: (seat: number) => void,
  ) {}

  /** Something moves or has changed since it was drawn. */
  get needsDrawing(): boolean {
    return this.changed || this.mode === StageMode.Intro || (this.mode === StageMode.Blending && !this.settled);
  }

  private get settled(): boolean {
    return this.engine!.stopped && !this.symbols.length && !this.particles.length;
  }

  idle(): void {
    this.clear(StageMode.Idle);
  }

  open(): void {
    this.clear(StageMode.Open);
  }

  /** Berries and names by seat. */
  intro(berries: readonly Berry[], names: readonly string[], now: number): void {
    this.clear(StageMode.Intro);
    this.berries = berries;
    this.names = names;
    this.introStart = now;
    this.landingShake = this.createLandingShake();
  }

  blend(now: number): void {
    this.mode = StageMode.Blending;
    this.engine = new BlenderEngine(now, this.players);
  }

  /** The game's report keeps the simulated players going while the page is in the background and doesn't draw. */
  clock(gameFrame: number, now: number): void {
    if (!this.engine) return;
    this.engine.clock(gameFrame, now);
    this.advance(now);
  }

  gamePressed(score: BlenderScore, gameFrame: number, now: number): void {
    if (!this.engine?.gamePressed(score, gameFrame)) return;
    this.pressedAt = this.frameAt(now);
    this.showScore(GAME_SEAT, score, now);
  }

  private advance(now: number): void {
    const engine = this.engine!;
    const sent = engine.advance(now);
    this.presses.push(...sent);
    sent.forEach(({ seat }) => this.onPress(seat));
    if (engine.endFrame !== null) this.presses = this.presses.filter(({ frame }) => frame <= engine.endFrame!);
    this.presses.filter(({ frame }) => frame <= engine.frame).forEach(({ seat }) => this.showScore(seat, BlenderScore.Best, now));
    this.presses = this.presses.filter(({ frame }) => frame > engine.frame);
  }

  private get players(): number {
    return this.berries.length;
  }

  private slot(seat: number): Slot {
    return SLOTS[slotOf(seat, this.players)];
  }

  private clear(mode: StageMode): void {
    this.mode = mode;
    this.engine = null;
    this.symbols = [];
    this.particles = [];
    this.presses = [];
    this.pressedAt = -Infinity;
    this.shake = { ...NO_OFFSET, start: 0 };
    this.changed = true;
  }

  private showScore(seat: number, score: BlenderScore, now: number): void {
    const start = this.frameAt(now);
    this.symbols.push({ start, slot: this.slot(seat), score });
    for (let i = random(2); i >= 0; i--) {
      // Around the center's edge
      const angle = Math.random() * 2 * Math.PI;
      this.particles.push({
        start,
        x: CENTER_X + Math.trunc(Math.cos(angle) * 64),
        y: CENTER_Y + Math.trunc(Math.sin(angle) * 64),
        speedX: 16 - random(32),
        speedY: 16 - random(32),
      });
    }

    if (score !== BlenderScore.Best || !this.engine!.fast || this.reducedMotion) return;
    const strength = Math.trunc(this.engine!.speed / 100) - 10;
    const { x, y } = this.hitShake(start);
    const hit = () => random(strength) - Math.trunc(strength / 2);
    this.shake = { start, x: x || hit(), y: y || hit() };
  }

  draw(context: CanvasRenderingContext2D, graphics: BlenderGraphics, now: number): void {
    this.changed = false;
    context.imageSmoothingEnabled = false;
    context.fillStyle = '#000';
    context.fillRect(0, 0, SCREEN_WIDTH, SCREEN_HEIGHT);

    if (this.mode === StageMode.Intro) {
      const frame = Math.floor(this.frameAt(now) - this.frameAt(this.introStart));
      this.drawIntro(context, graphics, Math.max(0, frame));
      return;
    }
    if (this.mode === StageMode.Blending) {
      this.advance(now);
      this.drawBlending(context, graphics, this.frameAt(now));
      return;
    }
    if (this.mode === StageMode.Idle) graphics.drawCenter(context, startPosition(2), FULL_SCALE, 0, 0);
    this.drawHousing(context, graphics, NO_OFFSET, false);
  }

  private drawIntro(context: CanvasRenderingContext2D, graphics: BlenderGraphics, frame: number): void {
    const start = startPosition(this.players);
    const thrown = this.players * THROW_FRAMES;
    if (frame < thrown + LANDED) {
      this.drawHousing(context, graphics, NO_OFFSET, false);
      const fallen = frame - thrown - FALL_START + 1;
      // While it falls the center is in front of everything
      if (fallen > 0) graphics.drawCenter(context, start - FALL_TURN + fallen * 0x200, FALL_SCALE + fallen * 4, 0, 0);
      else this.drawThrow(context, graphics, frame);
      return;
    }

    const landed = frame - thrown;
    const offset = this.landingShake[landed - LANDED] ?? NO_OFFSET;
    graphics.drawCenter(context, start, FULL_SCALE, offset.x, offset.y);
    this.drawHousing(context, graphics, offset, true);
    this.drawCountdown(context, graphics, landed - COUNTDOWN_START);
    this.drawNames(context, graphics, offset);
  }

  /** A berry hops along from its player's corner towards the center, and shrinks and turns on its way. */
  private drawThrow(context: CanvasRenderingContext2D, graphics: BlenderGraphics, frame: number): void {
    const seat = Math.floor(frame / THROW_FRAMES);
    const berry = this.berries[seat];
    if (!berry) return;
    const { left, top } = this.slot(seat);
    const age = (frame % THROW_FRAMES) + 1;
    let x = left ? -10 : SCREEN_WIDTH + 10;
    let y = top ? 20 : 140;
    let ground = y;
    let up = 10;
    let bounce = 10;
    let bounces = 0;
    for (let i = 0; i < age; i++) {
      x += left ? 2 : -2;
      y += (top ? 1 : -1) - up;
      ground += top ? 1 : -1;
      up--;
      if (ground < y) {
        up = --bounce;
        if (++bounces > 3) return;
      }
    }
    graphics.drawBerry(context, berry.itemId, x, y, (left ? 3 : -3) * age, 1 - age / 256);
  }

  private drawCountdown(context: CanvasRenderingContext2D, graphics: BlenderGraphics, frame: number): void {
    if (frame < 0) return;
    for (const { number, drop, from, stop, frames } of COUNTDOWN) {
      if (frame >= frames) {
        frame -= frames;
        continue;
      }
      const falling = Math.max(0, frame + 1 - drop - COUNTDOWN_HOLD);
      const y = Math.min(stop, from + (frame + 1) * 8) + falling * 4;
      if (number) graphics.drawNumber(context, number, CENTER_X, y);
      else graphics.drawStart(context, CENTER_X, y);
      return;
    }
  }

  private drawBlending(context: CanvasRenderingContext2D, graphics: BlenderGraphics, now: number): void {
    const engine = this.engine!;
    const offset = this.hitShake(now);
    graphics.drawCenter(context, engine.arrow, FULL_SCALE, offset.x, offset.y);
    this.drawHousing(context, graphics, offset, true, now);

    this.particles = this.particles.filter((particle) => now - particle.start < PARTICLE.length);
    for (const { start, x, y, speedX, speedY } of this.particles) {
      const age = Math.max(0, Math.floor(now - start));
      graphics.drawParticle(context, PARTICLE[age], x + Math.trunc((speedX * age) / 8), y + Math.trunc((speedY * age) / 8));
    }

    this.drawNames(context, graphics, offset);

    this.symbols = this.symbols.filter((symbol) => now - symbol.start < SYMBOL_FRAMES);
    for (const { start, slot, score } of this.symbols) {
      const age = Math.max(0, Math.floor(now - start));
      const best = score === BlenderScore.Best;
      const picture = best ? 2 + (Math.floor(age / 4) % 2) : score === BlenderScore.Good ? 0 : 1;
      const rise = best ? Math.min(2 * age, 12) : Math.floor(age / 3);
      // Between the player's arrow and the center
      graphics.drawSymbol(context, picture, slot.arrow.x + (slot.left ? 10 : -10), slot.arrow.y + (slot.top ? 10 : -10) - rise);
    }
  }

  /** The housing with its progress bar, speed and arrows. occupied: the players have taken their places, now: to flash. */
  private drawHousing(context: CanvasRenderingContext2D, graphics: BlenderGraphics, { x, y }: Offset, occupied: boolean, now = 0): void {
    graphics.drawHousing(context, x, y);
    graphics.drawProgress(context, Math.floor(((this.engine?.shownProgress ?? 0) * 64) / MAX_PROGRESS), 88 + x, y);
    const digits = String(this.engine?.rpm ?? 0).padStart(5, '0');
    // The point is part of the housing
    [96, 104, 112, 128, 136].forEach((left, i) => graphics.drawDigit(context, Number(digits[i]), left + x, 136 + y));

    const pictures = SLOTS.map(() => 0);
    for (let seat = 0; occupied && seat < this.players; seat++) {
      // Only the own arrow flashes at a press
      pictures[slotOf(seat, this.players)] = (seat === GAME_SEAT ? FLASH[Math.floor(now - this.pressedAt)] : undefined) ?? 1;
    }
    SLOTS.forEach(({ arrow, left, top }, slot) =>
      graphics.drawArrow(context, pictures[slot], arrow.x + x, arrow.y + y, left, top));
  }

  private drawNames(context: CanvasRenderingContext2D, graphics: BlenderGraphics, { x, y }: Offset): void {
    this.names.forEach((name, seat) => {
      const field = this.slot(seat).name;
      // As on the game's screen, where its player's own name is red
      graphics.drawName(context, name, seat === GAME_SEAT ? NameColor.Red : NameColor.Gray, field.x + x, field.y + y);
    });
  }

  private hitShake(frame: number): Offset {
    const age = Math.max(0, Math.floor(frame - this.shake.start));
    return { x: towardsZero(this.shake.x, age), y: towardsZero(this.shake.y, age) };
  }

  private createLandingShake(): Offset[] {
    if (this.reducedMotion) return [];
    const offsets: Offset[] = [];
    let { x, y } = NO_OFFSET;
    const next = (value: number, range: number) => (value === 0 ? random(range) - range / 2 : towardsZero(value, 1));
    // At the last frame everything is back in its place
    for (let frame = 1; frame < LANDING_SHAKE_FRAMES; frame++) {
      const range = frame < 10 ? 16 : 8;
      x = next(x, range);
      y = next(y, range);
      offsets.push({ x, y });
    }
    return offsets;
  }

  private frameAt(time: number): number {
    return (time * FRAME_RATE) / 1000;
  }
}
