import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, OnInit, output, signal, untracked } from '@angular/core';
import { AbstractDeviceWizard } from '../deviceWizard.abstract';
import { LinkDeviceUtils } from '../../../../../shared/linkDeviceUtils';
import { EmulatorComponent } from '../../../../emulator/emulator.component';
import { EmulatorService } from '../../../../../services/emulator.service';
import { EmulatorPlayer } from '../../../../../services/emulator/emulatorPlayer';
import {ToastService, ToastType} from '../../../../../services/toast.service';
import { GameSeries } from '../../../../../emulator/emulatorGame';
import {StatusEmitter} from '../../../../../shared/linkExchange/statusEmitter/statusEmitter';
import {DeviceType, LinkDeviceService} from '../../../../../services/linkdevice.service';
import {LinkDeviceConnection} from '../../../../../services/linkDevice/linkDeviceConnection';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {take} from 'rxjs';
import {TextBoxMessage} from '../../../../textBox/textBox.component';

// 'loading': the emulator itself, 'pick': choose a game, 'linking': enabling link mode, 'connected': ready
enum BrowserPhase {
  Loading = 'loading',
  Pick = 'pick',
  Linking = 'linking',
  Connected = 'connected',
}
enum DropTarget {
  Rom = 'rom',
  Save = 'save',
}

const SERIES = GameSeries.Pokemon;

const EXTENSIONS: Record<DropTarget, RegExp> = { [DropTarget.Rom]: /\.gba$/i, [DropTarget.Save]: /\.sav$/i };

/**
 * The emulator in the page as the linked device. <celio-emulator> chooses the game and plays it right
 * here in the panel; once a game runs, its link adapter is the device, like a GBA on a GB-Link.
 */
@Component({
  selector: 'celio-browser-wizard',
  imports: [EmulatorComponent],
  templateUrl: './browserWizard.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 flex-col' },
})
export class BrowserWizardComponent implements AbstractDeviceWizard, OnInit {
  /** Whose emulator plays: 0 for Player 1, the only one outside the Local page. */
  readonly player = input(0);
  readonly message = output<TextBoxMessage>();
  readonly deviceReady = output<StatusEmitter>();
  readonly cancel = output<void>();
  readonly disconnected = output<void>();

  private readonly emulators = inject(EmulatorService);
  private readonly toastService = inject(ToastService);
  private linkDeviceService = inject(LinkDeviceService);
  private destroyRef = inject(DestroyRef);

  protected readonly phase = signal<BrowserPhase>(BrowserPhase.Loading);
  protected readonly BrowserPhase = BrowserPhase;
  protected readonly DropTarget = DropTarget;
  // The files dropped or chosen, until the game starts
  protected readonly rom = signal<File | null>(null);
  protected readonly save = signal<File | null>(null);
  protected readonly dragOver = signal<DropTarget | null>(null);
  protected readonly starting = computed(() => this.emulatorService.starting());
  // The game played last, kept in this browser with its save: Start plays it while no other game is dropped
  protected readonly lastGame = computed(() => this.emulatorService.kept(SERIES)[0] ?? null);
  // The id of the dropped ROM's game, once it is read
  private readonly romId = signal<string | null>(null);
  // The chosen game as this browser keeps it, with its save
  private readonly kept = computed(() => {
    const id = this.rom() ? this.romId() : this.lastGame()?.id;
    return this.emulatorService.library().find((game) => game.id === id) ?? null;
  });
  // No save was dropped: Start continues the one this browser keeps. A dropped save is always used
  private readonly useKeptSave = computed(() => !this.save() && !!this.kept()?.save);
  // The names in full, for hovering over names too long for their field
  // A kept game has no file name of its own: its ROM's name, like the name its save downloads under
  protected readonly romName = computed(() => {
    const last = this.lastGame();
    return this.rom()?.name ?? (last ? `${last.name}.gba` : null);
  });
  protected readonly saveName = computed(() =>
    this.useKeptSave() ? `${this.kept()!.name}.sav` : (this.save()?.name ?? null));
  // The game saved in this browser since its save was last downloaded: the browser has a newer save
  protected readonly newerSave = computed(() =>
    this.kept()?.unsaved ? 'This browser has progress you haven\'t downloaded.' : null);
  // The dropped save and the game whose kept save it replaced
  private replaced: { save: File; id: string } | null = null;

  /** This player's emulator, which keeps this player's games and saves. */
  private get emulatorService(): EmulatorPlayer {
    return this.emulators.player(this.player());
  }

  private get connection(): LinkDeviceConnection | undefined {
    return this.linkDeviceService.getConnection(this.player());
  }

  // The connection whose disconnect this wizard reports
  private watched: LinkDeviceConnection | undefined;
  // Outputs can't emit any more once the wizard is gone
  private destroyed = false;

  constructor() {
    this.destroyRef.onDestroy(() => this.destroyed = true);

    // A dropped save replaces the kept save of the chosen game, once that game is known
    effect(() => {
      const save = this.save();
      const id = this.kept()?.id;
      if (!save || !id || (this.replaced?.save === save && this.replaced.id === id)) return;
      this.replaced = { save, id };
      untracked(() => this.replaceKeptSave(save, id));
    });

    // Loading a game links it, closing it goes back to choosing one; the connection stays
    effect(() => {
      const hasGame = !!this.emulatorService.game();
      untracked(() => {
        if (this.phase() === BrowserPhase.Loading) return;
        if (hasGame) this.connect();
        else this.gameClosed();
      });
    });
  }

  async ngOnInit(): Promise<void> {
    this.message.emit({ text: 'Loading the emulator', waiting: true });
    if (!(await this.emulatorService.prepare())) {
      if (this.destroyed) return;
      this.toastService.show('The emulator didn\'t load. Check your connection and try again.', ToastType.Error, 5000);
      this.cancel.emit();
      return;
    }
    if (this.destroyed) return;
    this.phase.set(BrowserPhase.Pick);
    if (!this.emulatorService.game()) {
      this.message.emit({ text: 'Choose your game and save file.', arrow: true });
    }
    else {
      this.connect()
    }
  }

  protected onDragOver(event: DragEvent, target: DropTarget): void {
    event.preventDefault();
    this.dragOver.set(target);
  }

  protected onDrop(event: DragEvent, target: DropTarget): void {
    event.preventDefault();
    this.dragOver.set(null);
    this.take(Array.from(event.dataTransfer?.files ?? []), target);
  }

  protected onPicked(event: Event, target: DropTarget): void {
    const input = event.target as HTMLInputElement;
    this.take(Array.from(input.files ?? []), target);
    input.value = '';
  }

  /** Plays the dropped game with its save. Runs from the click, which the game's sound needs. */
  protected async start(): Promise<void> {
    const last = this.lastGame();
    const rom = this.rom() ?? (last ? await this.emulatorService.keptRom(last.id) : null);
    if (this.destroyed) return;
    if (!rom) {
      this.toastService.show('That game isn\'t kept in this browser any more. Drop its .gba file.', ToastType.Error, 5000);
      return;
    }
    // Without a save file the kept one continues
    const save = this.save();
    const result = await this.emulatorService.openFiles(save ? [rom, save] : [rom], SERIES);
    if (this.destroyed) return;
    if (!result.ok) this.toastService.show(result.message, ToastType.Error, 5000);
    else if (result.notice) this.toastService.show(result.notice, ToastType.Warning, 6000);
  }

  private async replaceKeptSave(save: File, id: string): Promise<void> {
    const result = await this.emulatorService.replaceKeptSave(id, save, SERIES);
    if (this.destroyed || result.ok) return;
    this.toastService.show(result.message, ToastType.Error, 5000);
    // Not this game's save: it isn't used either
    if (this.save() === save) this.save.set(null);
  }

  // Takes the file of the panel's kind; a file of the other kind goes to the other panel
  private take(files: File[], target: DropTarget): void {
    const rom = files.find((file) => EXTENSIONS.rom.test(file.name));
    const save = files.find((file) => EXTENSIONS.save.test(file.name));
    if (!rom && !save) {
      this.toastService.show(target === DropTarget.Rom ? 'That isn\'t a game. Drop a .gba file.' : 'That isn\'t a save. Drop a .sav file.', ToastType.Error, 4000);
      return;
    }
    if (rom) {
      this.rom.set(rom);
      this.romId.set(null);
      // Another game: the dropped save belongs to the last one, unless it came along with this one
      this.save.set(null);
      this.emulatorService.romId(rom).then((id) => {
        if (this.rom() === rom) this.romId.set(id);
      });
    }
    if (save) this.save.set(save);
  }

  /**
   * Ends the connection and closes the game, so the next connect starts by choosing a game again.
   * The connection's disconnect event tells the controller.
   */
  protected disconnect(): void {
    // First, so the controller still cancels the link of a running game
    this.connection?.disconnect();
    this.emulatorService.close();
  }

  /** Links the loaded game: connects the emulator once, then enables link mode. */
  private connect(): void {
    // The effect and ngOnInit may both see the same game
    if (this.phase() !== BrowserPhase.Pick) return;
    this.phase.set(BrowserPhase.Linking);

    const connection = this.connection;
    if (connection) {
      this.onConnected(connection);
      return;
    }
    this.linkDeviceService.connect(this.player(), DeviceType.Browser)
      .then(() => {
        if (this.destroyed) return;
        this.onConnected(this.connection!);
      })
      .catch(error => {
        if (this.destroyed) return;
        this.toastService.show(String(error?.message ?? error), ToastType.Error, 4000);
        console.error(error);
        this.phase.set(BrowserPhase.Pick);
      });
  }

  private onConnected(connection: LinkDeviceConnection): void {
    // The connection outlives games: its disconnect is only watched once
    if (this.watched !== connection) {
      this.watched = connection;
      connection.disconnectEvents$
        .pipe(take(1), takeUntilDestroyed(this.destroyRef))
        .subscribe(() => this.disconnected.emit());
    }
    this.renewSession();
  }

  renewSession(): void {
    const connection = this.connection;
    // Without a game the next one loaded starts the session
    if (!connection || !this.emulatorService.game()) return;

    this.phase.set(BrowserPhase.Linking);
    this.message.emit({ text: 'Starting link mode', waiting: true });
    const statusEmitter = new StatusEmitter(connection);

    LinkDeviceUtils.tryEnableLinkMode(statusEmitter)
      .then(() => {
        if (this.destroyed) return;
        this.phase.set(BrowserPhase.Connected);
        this.deviceReady.emit(statusEmitter);
        this.message.emit({ text: 'Connected!' });
      })
      .catch(error => {
        console.error(error);
        if (!this.destroyed) this.toastService.show(String(error?.message ?? error), ToastType.Error, 4000);
        LinkDeviceUtils.sendCancel(statusEmitter).finally(() => {
          statusEmitter.destroy();
          if (!this.destroyed) this.disconnected.emit();
        });
      });
  }

  /** The game was closed: its link mode already ended. Choose a game again on the same connection. */
  private gameClosed(): void {
    this.rom.set(null);
    this.romId.set(null);
    this.save.set(null);
    this.phase.set(BrowserPhase.Pick);
    this.message.emit({ text: 'Choose your game and save file.' });
  }
}
