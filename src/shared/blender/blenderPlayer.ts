import { Observable } from 'rxjs';
import { Berry } from './berries';

/** The real game's seat in the blender's link: it leads, the simulated players take the ones after it. */
export const GAME_SEAT = 0;

/** How close the arrow was to a player's marker at a press. The values are the words the games send. */
export enum BlenderScore {
  Best = 0x4523,
  Good = 0x5432,
  Miss = 0x2345,
}

export enum BlenderPhase {
  /** The game isn't linked: its player has to talk to the blender attendant. */
  AwaitGame = 'awaitGame',
  /** The game is linking up: its player confirms with A, twice. */
  Linkup = 'linkup',
  /** The game's player chooses a berry; ours can still be changed. Entered again for another round. */
  ChooseBerry = 'chooseBerry',
  /** The game has its berry and has asked for ours. */
  AwaitBerries = 'awaitBerries',
  /** All berries are known: they fall into the blender, then the countdown. */
  Intro = 'intro',
  /** Our intro is done, the game's not yet. */
  AwaitStart = 'awaitStart',
  Blending = 'blending',
  /** The game sent the result, and its player is asked for another berry. */
  Results = 'results',
  /** The game saves: the page mustn't be closed. */
  Saving = 'saving',
}

export enum BlenderStopReason {
  No = 0x8888,
  NoBerries = 0x9999,
  CaseFull = 0xAAAA,
}

export type BlenderEvent =
  | { type: 'phase'; phase: BlenderPhase }
  /** The game's trainer name, from its link-up. */
  | { type: 'opponent'; name: string }
  /** The game's berry, right before the Intro phase. */
  | { type: 'gameBerry'; berry: Berry }
  /** The number of frames the game has blended so far; comes in steps of about three. */
  | { type: 'clock'; gameFrame: number }
  /** The game's player pressed at gameFrame (counted like clock's). */
  | { type: 'score'; score: BlenderScore; gameFrame: number }
  /** The game's own measurement, which decides the Pokéblock. Right before the Results phase. */
  | { type: 'result'; frames: number; maxRpm: number /* x 100 */ }
  /** What the game's player wants, right before the Saving phase: the simulated players always go on. */
  | { type: 'decision'; again: true }
  | { type: 'decision'; again: false; reason: BlenderStopReason }
  /** The game linked for something else than the blender, or it is a game without one. */
  | { type: 'otherRoom' };

/** A simulated player at the blender. Calls outside their phase are ignored. */
export interface BlenderPlayer {
  readonly events$: Observable<BlenderEvent>;
  readonly phase: BlenderPhase;

  /** The berry it blends. A change counts from the next time the game asks for it. */
  berry: Berry;
  /** Intro: the page's intro and countdown have ended. */
  introFinished(): void;
  /** Blending: a perfect press. */
  press(): void;
}
