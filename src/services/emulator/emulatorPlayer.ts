import {computed, NgZone, signal, Signal, WritableSignal} from '@angular/core';
import {GbaEmulator} from '../../emulator/gbaEmulator';
import {EmulatorInput} from '../../emulator/emulatorInput';
import {GameStore, StoredGame} from '../../emulator/gameStore';
import {describeGame, EmulatorGame, GameSeries, identifyGame, knownSeries} from '../../emulator/emulatorGame';
import {crc32} from '../../emulator/pokemonRom';
import {LinkAdapter} from '../../emulator/link/linkAdapter';

const EMULATOR_URL = 'emulator/';

export type OpenResult =
  | { ok: true; notice?: string }
  | { ok: false; message: string };

/** What the players of the EmulatorService share: the kept games and the settings. */
export interface EmulatorShared {
  readonly store: GameStore;
  readonly library: Signal<StoredGame[]>;
  readonly frame: Signal<boolean>;
  /** The player that takes the keyboard and gamepads. */
  readonly activePlayer: WritableSignal<number>;
  refreshLibrary(): Promise<void>;
  setFrame(frame: boolean): void;
  /** A player turned its sound on: the others go quiet. */
  soundOn(index: number): void;
  /** Player 1's sound setting is remembered for the next visit. */
  rememberMuted(muted: boolean): void;
}

/**
 * The id a player's game is kept under: Player 1's is the ROM's CRC-32, as it was before there were
 * players; the others' add the player, so each player keeps their own ROM and save of the same game.
 */
export function keptId(crc: string, index: number): string {
  return index === 0 ? crc : `${crc}-p${index + 1}`;
}

/** The ROM's CRC-32 a kept game's id starts with. */
export function keptCrc(id: string): string {
  return id.split('-p')[0];
}

/** The player a kept game belongs to; games kept before there were players are Player 1's. */
export function keptPlayer(game: StoredGame): number {
  return game.player ?? 0;
}

/**
 * One emulated Game Boy Advance of the EmulatorService: its own emulator core, game, save, sound
 * and link adapter. The Local page links up to four; every other page plays Player 1's.
 */
export class EmulatorPlayer {
  /** The game that is loaded, null when none is. */
  readonly game = signal<EmulatorGame | null>(null);
  /** The game saved since its save was last downloaded. */
  readonly unsaved = signal(false);
  readonly muted: WritableSignal<boolean>;
  /** A game or a save is being opened. */
  readonly starting = signal(false);
  /** This player's kept games, last played first. */
  readonly library = computed(() => this.shared.library().filter(game => keptPlayer(game) === this.index));
  /** The Game Boy Player frame is shown around the game's screen (the same for every player). */
  readonly frame: Signal<boolean>;

  private emulator: GbaEmulator | null = null;
  private emulatorLoad: Promise<GbaEmulator> | null = null;
  private adapter: LinkAdapter | null = null;
  private input: EmulatorInput | null = null;
  private gameId: string | null = null;
  private romName = '';
  // The loaded game's ROM, for starting it with another save
  private rom: Uint8Array | null = null;

  constructor(readonly index: number, private readonly shared: EmulatorShared, private readonly zone: NgZone, muted: boolean) {
    this.muted = signal(muted);
    this.frame = shared.frame;
  }

  private get store(): GameStore {
    return this.shared.store;
  }

  /** The link adapter of the emulated GBA, for the link session. */
  get linkAdapter(): LinkAdapter | null {
    return this.adapter;
  }

  /** The link mode is running: the game shouldn't be changed or reset. */
  get linkActive(): boolean {
    return this.adapter?.active ?? false;
  }

  /** Loads the emulator without a game, so a page can link through it while the player chooses one. */
  async prepare(): Promise<boolean> {
    try {
      await this.ensureEmulator();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Plays the chosen files: a ROM, linked as the page's series, optionally with its save. A save on
   * its own replaces the save of the loaded game. Call from a user gesture (it starts the sound).
   */
  openFiles(files: File[], series: GameSeries): Promise<OpenResult> {
    return this.exclusive(() => this.open(files, series));
  }

  /** This player's kept game a ROM file belongs to has progress that was never downloaded. */
  async hasUnsavedProgress(romFile: File): Promise<boolean> {
    const id = await this.romId(romFile);
    return this.library().some(game => game.id === id && game.unsaved);
  }

  /** A save file replaces the save of a kept game that isn't running, before the game starts. */
  async replaceKeptSave(id: string, file: File, series: GameSeries): Promise<OpenResult> {
    if (this.gameId === id) return { ok: false, message: 'The game is running. Load the save from the game\'s buttons.' };
    const stored = await this.store.get(id);
    if (!stored) return { ok: false, message: 'That game isn\'t kept in this browser any more.' };
    const save = new Uint8Array(await file.arrayBuffer());
    if (save.length < describeGame(keptCrc(stored.id), stored.rom, series, stored.name).saveSize) {
      return { ok: false, message: `${file.name} isn't a save of this game.` };
    }
    if (!(await this.store.replaceSave(id, save))) return { ok: false, message: 'The save couldn\'t be kept in this browser.' };
    await this.shared.refreshLibrary();
    return { ok: true };
  }

  /** The id this player keeps a ROM file's game under. */
  async romId(romFile: File): Promise<string> {
    return keptId(crc32(new Uint8Array(await romFile.arrayBuffer())), this.index);
  }

  /** This player's kept games of a series. */
  kept(series: GameSeries): StoredGame[] {
    return this.library().filter(game => (game.series ?? knownSeries(keptCrc(game.id))) === series);
  }

  /** The ROM of a kept game as a file, to start it like a dropped one; null when it isn't kept any more. */
  async keptRom(id: string): Promise<File | null> {
    const stored = await this.store.get(id);
    return stored ? new File([stored.rom as Uint8Array<ArrayBuffer>], stored.name + '.gba') : null;
  }

  /** A page of a series opened: a loaded game of the other series is closed (its save stays kept). */
  useSeries(series: GameSeries): void {
    const game = this.game();
    if (game && game.series !== series && !this.linkActive) this.closeGame();
  }

  /** Plays a game kept in this browser, linked as the page's series. */
  playStored(id: string, series: GameSeries): Promise<OpenResult> {
    return this.exclusive(async () => {
      const stored = await this.store.get(id);
      if (!stored) return { ok: false, message: 'That game isn\'t kept in this browser any more.' };
      return this.start(stored.rom, describeGame(keptCrc(stored.id), stored.rom, series, stored.name), stored.save, stored.unsaved);
    });
  }

  async removeStored(id: string): Promise<void> {
    await this.store.remove(id);
    await this.shared.refreshLibrary();
  }

  // One game or save opens at a time, from the first click on
  private async exclusive(job: () => Promise<OpenResult>): Promise<OpenResult> {
    if (this.starting()) return { ok: false, message: 'The game is still starting.' };
    this.starting.set(true);
    try {
      return await job();
    } finally {
      this.starting.set(false);
    }
  }

  private async open(files: File[], series: GameSeries): Promise<OpenResult> {
    const romFile = files.find(f => !/\.sav$/i.test(f.name));
    const saveFile = files.find(f => /\.sav$/i.test(f.name));
    if (!romFile) {
      if (saveFile && this.game()) return this.loadSave(saveFile);
      return { ok: false, message: 'Choose your game\'s ROM (.gba), and its save (.sav) if you have one.' };
    }
    const rom = new Uint8Array(await romFile.arrayBuffer());
    const check = identifyGame(rom, series, romFile.name);
    let save: Uint8Array | null = null;
    let unsaved = false;
    if (saveFile) {
      save = new Uint8Array(await saveFile.arrayBuffer());
      if (save.length < check.game.saveSize) return { ok: false, message: `${saveFile.name} isn't a save of this game.` };
    } else {
      // Playing a kept game again from its ROM continues this player's save
      const stored = await this.store.get(keptId(check.game.crc32, this.index));
      save = stored?.save ?? null;
      unsaved = stored?.unsaved ?? false;
    }
    const result = await this.start(rom, check.game, save, unsaved);
    return result.ok && check.notice ? { ok: true, notice: check.notice } : result;
  }

  private async start(rom: Uint8Array, info: EmulatorGame, save: Uint8Array | null, unsaved: boolean): Promise<OpenResult> {
    if (this.linkActive) return { ok: false, message: 'Disconnect the link before changing the game.' };
    let emulator: GbaEmulator;
    try {
      emulator = await this.ensureEmulator();
    } catch {
      return { ok: false, message: 'The emulator didn\'t load. Check your connection and try again.' };
    }
    this.closeGame();
    if (!emulator.load(rom, save)) return { ok: false, message: 'The emulator couldn\'t start this ROM.' };
    const id = keptId(info.crc32, this.index);
    this.gameId = id;
    this.romName = info.name;
    this.rom = rom;
    this.game.set(info);
    this.unsaved.set(unsaved);
    // The game just started takes the keys
    this.shared.activePlayer.set(this.index);
    // Its screen is already up when one game replaces another
    if (this.input) this.resume();
    await this.store.put({
      id, player: this.index, title: info.title, name: info.name, series: info.series, rom, save: save ?? emulator.getSave(), unsaved,
    });
    await this.shared.refreshLibrary();
    return { ok: true };
  }

  /** Restarts the loaded game with another save. */
  private async loadSave(file: File): Promise<OpenResult> {
    const id = this.gameId;
    const rom = this.rom;
    const game = this.game();
    if (!id || !rom || !game || !this.emulator) return { ok: false, message: 'Start a game first.' };
    if (this.linkActive) return { ok: false, message: 'Disconnect the link before loading a save.' };
    const save = new Uint8Array(await file.arrayBuffer());
    if (save.length < game.saveSize) return { ok: false, message: `${file.name} isn't a save of this game.` };
    if (this.gameId !== id) return { ok: false, message: 'Start a game first.' };
    this.emulator.stop();
    if (!this.emulator.load(rom, save)) return { ok: false, message: 'The emulator couldn\'t start the game with this save.' };
    this.unsaved.set(false);
    if (this.input) this.resume();
    await this.store.updateSave(id, save);
    await this.store.markDownloaded(id);
    await this.shared.refreshLibrary();
    return { ok: true };
  }

  /** The battery save as a file the player keeps, the size a cartridge holds. */
  downloadSave(): void {
    const emulator = this.emulator;
    const id = this.gameId;
    if (!emulator || !id) return;
    // A save from the last second is stored first, so it can't come back as not downloaded
    emulator.checkSave();
    const save = emulator.getSave();
    const url = URL.createObjectURL(new Blob([save as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = this.romName + '.sav';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    this.store.markDownloaded(id).then(() => this.zone.run(() => {
      if (this.gameId === id) this.unsaved.set(false);
      this.shared.refreshLibrary();
    }));
  }

  /** Power-cycles the game; the battery save is kept. */
  reset(): void {
    // Also while linked, like the power switch of a GBA on its cable: pages lock it where it would break the link
    this.emulator?.reset();
  }

  /** Closes the loaded game (its save stays kept in this browser). */
  close(): void {
    this.closeGame();
  }

  /** Stores a save the game wrote within the last second, before its next save check. */
  keepSave(): void {
    this.emulator?.checkSave();
  }

  private closeGame(): void {
    if (!this.emulator || !this.game()) return;
    this.emulator.checkSave();
    this.adapter?.stop();
    this.emulator.unload();
    this.gameId = null;
    this.rom = null;
    this.game.set(null);
    this.unsaved.set(false);
  }

  /** Turning the sound on turns the other players' sound off, so only one game is heard. */
  setMuted(muted: boolean): void {
    this.applyMuted(muted);
    if (!muted) this.shared.soundOn(this.index);
    if (this.index === 0) this.shared.rememberMuted(muted);
    // Some browsers only start sound on a click like this one
    if (!muted) this.startSound();
  }

  /** Sets the sound without telling the other players: for when another player's sound went on. */
  applyMuted(muted: boolean): void {
    this.muted.set(muted);
    this.emulator?.setVolume(muted ? 0 : 1);
  }

  setFrame(frame: boolean): void {
    this.shared.setFrame(frame);
  }

  /** This player takes the keyboard and gamepads, e.g. when its screen is clicked. */
  activate(): void {
    this.shared.activePlayer.set(this.index);
  }

  /** Shows the game on this canvas, with these touch controls, and runs it. */
  attachView(canvas: HTMLCanvasElement, touchArea: HTMLElement | null): void {
    const emulator = this.emulator;
    if (!emulator) return;
    this.input?.detach();
    emulator.attachCanvas(canvas);
    const view = canvas.ownerDocument.defaultView ?? window;
    // With several players on the page only the active one takes keys; touch goes to the screen touched
    const isActive = () => !!this.game() && this.shared.activePlayer() === this.index;
    const input = new EmulatorInput(emulator, isActive, touchArea, () => this.startSound(), view);
    this.input = input;
    this.zone.runOutsideAngular(() => input.attach());
    this.resume();
  }

  /** The game's screen went away: it pauses. */
  detachView(): void {
    this.input?.detach();
    this.input = null;
    this.emulator?.attachCanvas(null);
    this.emulator?.checkSave();
    this.emulator?.stop();
  }

  private resume(): void {
    const emulator = this.emulator;
    if (!emulator || !emulator.loaded) return;
    this.startSound();
    this.zone.runOutsideAngular(() => emulator.start());
  }

  /** The sound also clocks the game in background tabs, so a link keeps going there. */
  private startSound(): void {
    const emulator = this.emulator;
    if (!emulator) return;
    this.zone.runOutsideAngular(() => emulator.enableAudio(EMULATOR_URL + 'audio-worklet.js').catch(() => {}));
  }

  private ensureEmulator(): Promise<GbaEmulator> {
    this.emulatorLoad ??= this.createEmulator().catch((e) => {
      this.emulatorLoad = null;
      throw e;
    });
    return this.emulatorLoad;
  }

  // Every player has a core of its own: each call of the core's factory makes a new instance with its own memory
  private async createEmulator(): Promise<GbaEmulator> {
    const emulator = await this.zone.runOutsideAngular(() => GbaEmulator.create(EMULATOR_URL));
    emulator.setVolume(this.muted() ? 0 : 1);
    emulator.onSaveChange = (save) => {
      const id = this.gameId;
      if (!id) return;
      this.store.updateSave(id, save).then(() => this.zone.run(() => {
        if (this.gameId === id) this.unsaved.set(true);
        this.shared.refreshLibrary();
      }));
    };
    this.emulator = emulator;
    this.adapter = new LinkAdapter(emulator.linkPort());
    return emulator;
  }
}
