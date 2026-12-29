import { describe, expect, it } from 'vitest';
import {
  BlenderEngine, FRAME_RATE, GAME_PRESS_DELAY, PLAYER_PRESS_DELAY, Press, rankSeats, slotOf, speedToRpm,
} from '../../src/shared/blender/blenderEngine';
import { BlenderScore, GAME_SEAT } from '../../src/shared/blender/blenderPlayer';

const PLAYER_SEAT = 1;

// The middle of a frame, clear of rounding
const timeOf = (frame: number) => ((frame + 0.5) * 1000) / FRAME_RATE;

/** How the games judge a press, by the arrow and the place of the marker. */
function judge(arrow: number, slot: number): BlenderScore {
  const offset = (arrow >> 8) + 24 - [32, 224, 96, 160][slot];
  if (offset < 0 || offset >= 48) return BlenderScore.Miss;
  return offset >= 20 && offset < 28 ? BlenderScore.Best : BlenderScore.Good;
}

/** Runs a blender frame by frame along with a game that reports every frame. */
class Bench {
  readonly engine: BlenderEngine;
  frame = 0;
  presses: Press[] = [];

  /** simulated: the simulated players press. */
  constructor(players = 2, simulated = false) {
    this.engine = new BlenderEngine(0, players);
    if (!simulated) (this.engine as any).simulatePresses = () => [];
  }

  next(): void {
    this.frame++;
    this.engine.clock(this.frame, timeOf(this.frame));
    this.presses.push(...this.engine.advance(timeOf(this.frame)));
  }

  runTo(frame: number): void {
    while (this.frame < frame) this.next();
  }
}

/** These players always hit the first frame of their best window, and the hit counts in that same frame. */
function playPerfectly(seats: readonly number[], players = 2) {
  const bench = new Bench(players);
  const log: number[][] = [];
  const last = [-99, -99, -99, -99];
  while (bench.engine.endFrame === null && bench.frame < 5000) {
    bench.next();
    const { frame, engine } = bench;
    for (const seat of seats) {
      if (judge(engine.arrow, slotOf(seat, players)) !== BlenderScore.Best || frame - last[seat] <= 8) continue;
      last[seat] = frame;
      // As if the game's player had pressed so early that it counts now, for either seat
      (engine as any).addHit({ frame, seat, score: BlenderScore.Best });
      (engine as any).arrowOffset = 0;
      log.push([frame, seat, engine.speed, (engine as any).state.progress]);
    }
  }
  return { bench, log };
}

describe('Blender engine', () => {
  it('shows the speed as the games do', () => {
    expect([128, 320, 1500, 2000, 4000].map(speedToRpm)).toEqual([703, 1757, 8239, 10986, 21972]);
  });

  it('ranks by best, then good, then fewest misses', () => {
    expect(rankSeats([{ best: 1, good: 9, miss: 0 }, { best: 2, good: 0, miss: 5 }])).toEqual([1, 0]);
    expect(rankSeats([{ best: 1, good: 2, miss: 3 }, { best: 1, good: 2, miss: 2 }])).toEqual([1, 0]);
    expect(rankSeats([{ best: 1, good: 2, miss: 3 }, { best: 1, good: 2, miss: 3 }])).toEqual([0, 1]);
  });

  it('reaches the first best windows when the games do', () => {
    const bench = new Bench();
    const first: Partial<Record<number, number>> = {};
    while (bench.frame < 400) {
      bench.next();
      for (const seat of [GAME_SEAT, PLAYER_SEAT] as const) {
        if (judge(bench.engine.arrow, slotOf(seat, 2)) === BlenderScore.Best) first[seat] ??= bench.frame;
      }
    }
    expect(first).toEqual({ [GAME_SEAT]: 56, [PLAYER_SEAT]: 312 });
  });

  it('blends like the games with two perfect players', () => {
    const { bench, log } = playPerfectly([GAME_SEAT, PLAYER_SEAT]);
    expect(log.slice(0, 8)).toEqual([
      [56, 0, 320, 5], [162, 1, 494, 13], [229, 0, 675, 25], [278, 1, 859, 40],
      [316, 0, 1045, 59], [348, 1, 1231, 81], [375, 0, 1419, 106], [398, 1, 1607, 135],
    ]);
    expect(bench.engine.endFrame).toBe(861);
    expect(bench.engine.maxRpm).toBe(18967);
    expect(bench.engine.hitCounts.map((hits) => hits.best)).toEqual([19, 19]);
  });

  it('blends like the games with one perfect player', () => {
    const { bench } = playPerfectly([GAME_SEAT]);
    expect(bench.engine.endFrame).toBe(1510);
    expect(bench.engine.maxRpm).toBe(15897);
    expect(bench.engine.hitCounts[GAME_SEAT].best).toBe(31);
  });

  it.each([3, 4])('changes the speed by a share of %i players', (players) => {
    const bench = new Bench(players);
    expect(bench.engine.arrow).toBe(players === 3 ? 0xc000 : 0);
    const speedAfter = (score: BlenderScore) => {
      bench.engine.gamePressed(score, bench.frame);
      bench.runTo(bench.frame + GAME_PRESS_DELAY);
      return bench.engine.speed;
    };
    const [best, good] = players === 3 ? [128, 85] : [96, 64];
    expect(speedAfter(BlenderScore.Best)).toBe(128 + best);
    expect(speedAfter(BlenderScore.Good)).toBe(128 + best + good);
    // The sixth frame slows down by one
    expect(speedAfter(BlenderScore.Miss)).toBe(128 + best - 1);
  });

  it.each([2, 3, 4])('the simulated ones of %i players hit perfectly, once a turn', (players) => {
    const bench = new Bench(players, true);
    const { engine } = bench;
    const arrows: number[] = [];
    const speeds: number[] = [];
    let turned = 0;
    let last = engine.arrow;
    while (engine.endFrame === null && bench.frame < 5000) {
      bench.next();
      arrows[bench.frame] = engine.arrow;
      speeds[bench.frame] = engine.speed;
      turned += (engine.arrow - last + 0x10000) % 0x10000;
      last = engine.arrow;
    }
    const counted = bench.presses.filter(({ frame }) => frame <= engine.endFrame!);
    // A press counts at the frame the arrow is closest to the middle of the marker
    for (const { seat, frame } of counted) {
      const marker = [0x2000, 0xe000, 0x6000, 0xa000][slotOf(seat, players)];
      const off = ((arrows[frame] - marker + 0x18000) % 0x10000) - 0x8000;
      expect(Math.abs(off)).toBeLessThanOrEqual(speeds[frame] / 2 + 1);
    }
    for (let seat = 1; seat < players; seat++) {
      expect(Math.abs(counted.filter((press) => press.seat === seat).length - turned / 0x10000)).toBeLessThanOrEqual(1);
      expect(engine.hitCounts[seat]).toEqual({ best: counted.filter((press) => press.seat === seat).length, good: 0, miss: 0 });
    }
    // Nothing after the end
    const sent = bench.presses.length;
    bench.runTo(engine.endFrame! + 300);
    expect(bench.presses).toHaveLength(sent);
  });

  it('a simulated player presses once at a marker, also when a miss slows the arrow down before it', () => {
    const bench = new Bench(2, true);
    // The first press goes out some frames before the arrow is there: right after it the game's player misses
    while (!bench.presses.length) bench.next();
    for (let i = 0; i < 3; i++) bench.engine.gamePressed(BlenderScore.Miss, bench.frame - 1);
    bench.runTo(bench.frame + 60);
    expect(bench.presses).toHaveLength(1);
  });

  it('counts a press of the game at its frame, however late it arrives', () => {
    const late = new Bench();
    const punctual = new Bench();
    punctual.engine.gamePressed(BlenderScore.Best, 56);
    late.runTo(70);
    const before = late.engine.arrow;
    late.engine.gamePressed(BlenderScore.Best, 56);
    // The shown arrow doesn't jump; it catches up over the next frames without ever turning back
    expect(late.engine.arrow).toBe(before);
    let last = before;
    while (late.frame < 150) {
      late.next();
      const moved = (late.engine.arrow - last + 0x10000) % 0x10000;
      expect(moved).toBeGreaterThan(0);
      expect(moved).toBeLessThan(late.engine.speed * 1.3);
      last = late.engine.arrow;
    }
    punctual.runTo(150);
    expect(late.engine.arrow).toBe(punctual.engine.arrow);
    expect(late.engine.speed).toBe(punctual.engine.speed);
  });

  it('applies presses after their way through the cable', () => {
    const bench = new Bench();
    bench.engine.gamePressed(BlenderScore.Best, 10);
    bench.runTo(10 + GAME_PRESS_DELAY - 1);
    expect(bench.engine.speed).toBe(0x80);
    bench.next();
    expect(bench.engine.speed).toBe(0x80 + 192);
  });

  it('applies the press of a simulated player when the game does', () => {
    const bench = new Bench(2, true);
    while (!bench.presses.length) bench.next();
    expect(bench.presses[0]).toEqual({ seat: PLAYER_SEAT, frame: bench.frame + PLAYER_PRESS_DELAY });
    bench.runTo(bench.presses[0].frame - 1);
    expect(bench.engine.hitCounts[PLAYER_SEAT].best).toBe(0);
    bench.next();
    expect(bench.engine.hitCounts[PLAYER_SEAT].best).toBe(1);
  });

  it.each([24, 60, 120, 144])('turns the same on a %d Hz display', (hertz) => {
    const { engine } = new Bench();
    engine.gamePressed(BlenderScore.Best, 56);
    for (let i = 1; i * (1000 / hertz) < timeOf(300); i++) engine.advance(i * (1000 / hertz));
    engine.clock(300, timeOf(300));
    engine.advance(timeOf(300));
    const bench = new Bench();
    bench.engine.gamePressed(BlenderScore.Best, 56);
    bench.runTo(300);
    expect(Math.abs(engine.frame - 300)).toBeLessThanOrEqual(1);
    bench.runTo(engine.frame);
    expect(engine.arrow).toBe(bench.engine.arrow);
  });

  it('follows the reports of three frames at a time evenly', () => {
    const { engine } = new Bench();
    // The game starts 5 frames before us, its packets take up to a frame longer
    const packets = Array.from({ length: 400 }, (_, i) => ({ frame: i * 3 + 3, time: timeOf(i * 3 - 2 + ((i * 7) % 10) / 10) }));
    let next = 0;
    let last = 0;
    for (let time = 0; time < timeOf(1100); time += 1000 / 60) {
      while (packets[next].time <= time) engine.clock(packets[next].frame, packets[next++].time);
      engine.advance(time);
      expect(engine.frame - last).toBeGreaterThanOrEqual(0);
      if (time > 1000) expect(engine.frame - last).toBeLessThanOrEqual(2);
      last = engine.frame;
      if (time > 2000) expect(Math.abs(engine.frame - (time * FRAME_RATE) / 1000 - 4.5)).toBeLessThan(2);
    }
  });

  it('waits for a game that pauses, and goes on with it', () => {
    const bench = new Bench();
    bench.runTo(100);
    bench.engine.advance(timeOf(1000));
    const waiting = bench.engine.frame;
    expect(waiting).toBeLessThanOrEqual(160);
    for (let i = 1; i <= 300; i++) {
      bench.engine.clock(100 + i, timeOf(1000 + i));
      bench.engine.advance(timeOf(1000 + i));
      expect(bench.engine.frame).toBeGreaterThanOrEqual(waiting);
    }
    expect(Math.abs(bench.engine.frame - 400)).toBeLessThanOrEqual(2);
  });

  it('catches up after a background tab, where only the reports went on', () => {
    const bench = new Bench();
    bench.runTo(100);
    for (let frame = 103; frame <= 1000; frame += 3) bench.engine.clock(frame, timeOf(frame));
    bench.engine.advance(timeOf(1000));
    expect(Math.abs(bench.engine.frame - 1000)).toBeLessThanOrEqual(1);
  });

  it('ends by itself, whatever the game still reports', () => {
    const bench = new Bench();
    // Every one counts for as much as the best can
    for (let frame = 1; frame < 120; frame += 2) bench.engine.gamePressed(BlenderScore.Best, frame);
    while (bench.engine.endFrame === null) bench.next();
    const end = bench.engine.endFrame;
    expect(bench.engine.gamePressed(BlenderScore.Miss, end - GAME_PRESS_DELAY)).toBe(true);
    const hits = structuredClone(bench.engine.hitCounts);
    expect(bench.engine.gamePressed(BlenderScore.Miss, end)).toBe(false);
    bench.engine.clock(end + 1000, timeOf(end + 1));
    bench.engine.advance(timeOf(end + 1));
    expect(bench.engine.frame).toBe(end + 1);
    // Without the game's reports, as Ruby and Sapphire stop them at the end
    bench.engine.advance(timeOf(end + 1000));
    expect(bench.engine.stopped).toBe(true);
    expect(bench.engine.hitCounts).toEqual(hits);
  });

  it('stops within its frames once the game is done', () => {
    const bench = new Bench();
    bench.engine.gamePressed(BlenderScore.Best, 20);
    bench.runTo(100);
    const { speed } = bench.engine;
    bench.engine.finish(timeOf(100));
    bench.next();
    expect(bench.engine.speed).toBe(speed);
    bench.runTo(101 + Math.ceil(speed / 32));
    expect(bench.engine.stopped).toBe(true);
    const { arrow } = bench.engine;
    bench.next();
    expect(bench.engine.arrow).toBe(arrow);
  });
});
