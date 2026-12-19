import {Injectable, NgZone, signal} from '@angular/core';
import {GameStore, StoredGame} from '../emulator/gameStore';
import {LinkAdapter} from '../emulator/link/linkAdapter';
import {EmulatorPlayer, EmulatorShared} from './emulator/emulatorPlayer';

export type {OpenResult} from './emulator/emulatorPlayer';

const MUTED_KEY = 'celio-emulator-muted';
const FRAME_KEY = 'celio-emulator-frame';

/** The most emulators a page runs at once: one for each player of a link. */
export const MAX_EMULATOR_PLAYERS = 4;

/**
 * The Game Boy Advance emulators that play in the page, up to four (one for each player of the
 * Local page; every other page plays Player 1's), and the games kept in this browser. They stay
 * loaded while the player moves between pages; a game only runs while its screen is shown.
 *
 * Each player keeps their own games and saves. Only one player is heard at a time: turning one's
 * sound on turns the others' off. The keyboard and gamepads play the player last clicked or started.
 */
@Injectable({ providedIn: 'root' })
export class EmulatorService implements EmulatorShared {
  readonly store = new GameStore();
  readonly library = signal<StoredGame[]>([]);
  /** The Game Boy Player frame is shown around the games' screens. */
  readonly frame = signal(readFrame());
  readonly activePlayer = signal(0);

  private readonly players: EmulatorPlayer[] = [];

  constructor(private zone: NgZone) {
    this.refreshLibrary();
    // A game may have saved within the last second, before its next save check
    const keepSaves = () => this.players.forEach(player => player.keepSave());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') keepSaves();
    });
    window.addEventListener('pagehide', keepSaves);
  }

  /** The emulator of a player, 0 for Player 1; made when first asked for, its core when it first plays. */
  player(index: number): EmulatorPlayer {
    if (!Number.isInteger(index) || index < 0 || index >= MAX_EMULATOR_PLAYERS) {
      throw new RangeError(`There is no emulator for player ${index + 1}.`);
    }
    // Player 1 starts with the sound the way it was left; the others start quiet, so one game is heard
    return this.players[index] ??= new EmulatorPlayer(index, this, this.zone, index === 0 ? readMuted() : true);
  }

  async refreshLibrary(): Promise<void> {
    this.library.set(await this.store.list());
  }

  setFrame(frame: boolean): void {
    this.frame.set(frame);
    try {
      localStorage.setItem(FRAME_KEY, frame ? '1' : '0');
    } catch { /* storage blocked */ }
  }

  // Player 1 going quiet for another player isn't remembered: the next visit's Online page still has sound
  soundOn(index: number): void {
    this.players.forEach(player => {
      if (player.index !== index && !player.muted()) player.applyMuted(true);
    });
  }

  rememberMuted(muted: boolean): void {
    try {
      localStorage.setItem(MUTED_KEY, muted ? '1' : '0');
    } catch { /* storage blocked */ }
  }

  // ==================== Player 1, for the pages that play one emulator ====================

  /** Player 1's game, null when none is loaded. */
  get game() {
    return this.player(0).game;
  }

  /** Player 1's link adapter, for the link session. */
  get linkAdapter(): LinkAdapter | null {
    return this.player(0).linkAdapter;
  }

  /** Player 1's link mode is running: the game shouldn't be changed or reset. */
  get linkActive(): boolean {
    return this.player(0).linkActive;
  }

  /** Loads Player 1's emulator without a game. */
  prepare(): Promise<boolean> {
    return this.player(0).prepare();
  }

  /** Closes Player 1's game (its save stays kept in this browser). */
  close(): void {
    this.player(0).close();
  }
}

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTED_KEY) === '1';
  } catch {
    return false;
  }
}

/** The frame unless the player chose otherwise; phones and tablets leave it off, for a larger picture. */
function readFrame(): boolean {
  try {
    const stored = localStorage.getItem(FRAME_KEY);
    if (stored !== null) return stored === '1';
  } catch { /* storage blocked */ }
  return !window.matchMedia('(pointer: coarse)').matches;
}
