import {DestroyRef, inject, Injectable, OnDestroy, signal} from '@angular/core';
import { Subject } from 'rxjs';
import { CableLink } from '../../shared/trade/cableLink';
import { CableTradePartner, TradePhase } from '../../shared/trade/cableTrade';
import { PkmnFile } from '../../shared/trade/pkmnFile';
import {ToastService, ToastType} from '../../services/toast.service';
import {StatusEmitter} from '../../shared/linkExchange/statusEmitter/statusEmitter';

// 'connect': no device yet, 'party': choosing the Pokémon, 'linked': the simulated partner is on the cable
export enum SimulatorStep {
  Connect = 'connect',
  Party = 'party',
  Linked = 'linked',
}

export const PARTY_SIZE = 6;
const PKMN_FILE = /\.[pe]k3$/i;


@Injectable()
export class SimulatorController implements OnDestroy{
  private readonly toastService = inject(ToastService);

  readonly step = signal<SimulatorStep>(SimulatorStep.Connect);
  readonly party = signal<PkmnFile[]>([]);
  // The Pokémon the partner offers in the trade menu
  readonly selected = signal(0);
  readonly phase = signal<TradePhase | null>(null);
  // The Game Boy's side, while it is in the trade menu or trading
  readonly gameTrainer = signal<string | null>(null);
  readonly gameParty = signal<PkmnFile[]>([]);
  readonly gameOffer = signal<number | null>(null);

  private readonly renewSessionSubject = new Subject<void>();
  /** The partner closed the link session: the device needs a new one. The page renews it on the device selection. */
  readonly renewSession$ = this.renewSessionSubject.asObservable();

  private statusEmitter: StatusEmitter | undefined;
  private link: CableLink | undefined;
  // The game's trainer name from its last link-up, shown with its party
  private trainerName: string | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      const statusEmitter = this.statusEmitter;
      this.stopLink().finally(() => statusEmitter?.destroy());
    });
  }

  ngOnDestroy(): void {
    this.statusEmitter?.destroy();
  }

  selectDevice(statusEmitter: StatusEmitter): void {
    this.statusEmitter?.destroy();
    this.statusEmitter = statusEmitter;
    this.step.set(SimulatorStep.Party);
  }

  async disconnectDevice(): Promise<void> {
    const statusEmitter = this.statusEmitter;
    this.statusEmitter = undefined;
    this.step.set(SimulatorStep.Connect);
    await this.stopLink();
    statusEmitter?.destroy();
  }

  /** Adds the Pokémon of these files in order, as many as the party has room for. */
  async addFiles(files: File[]): Promise<void> {
    for (const file of files) {
      if (this.party().length >= PARTY_SIZE) {
        this.toastService.show('The party is full.', ToastType.Warning, 3000);
        return;
      }
      if (!PKMN_FILE.test(file.name)) {
        this.toastService.show(`${file.name} isn't a Pokémon. Drop .pk3 or .ek3 files.`, ToastType.Error, 4000);
        continue;
      }
      try {
        const pkmnFile = await PkmnFile.fromFile(file);
        this.party.update((party) => [...party, pkmnFile]);
      } catch (error) {
        this.toastService.show((error as Error).message, ToastType.Error, 4000);
      }
    }
  }

  select(index: number): void {
    this.selected.set(index);
  }

  remove(index: number): void {
    // The partner's party mustn't change under a running link
    if (this.step() === SimulatorStep.Linked) return;
    this.party.update((party) => party.filter((_, i) => i !== index));
    if (this.selected() >= index && this.selected() > 0) this.selected.update((selected) => selected - 1);
  }

  /** Downloads a Pokémon as a .pk3, e.g. one received in a trade. */
  download(index: number): void {
    const pkmnFile = this.party()[index];
    if (!pkmnFile) return;
    const url = URL.createObjectURL(new Blob([pkmnFile.decryptedBuffer.slice()], { type: 'application/octet-stream' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = pkmnFile.name.replace(/\.[ep]k3$/i, '') + '.pk3';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url));
  }

  /** Puts the simulated partner on the cable, ready for the Cable Club. */
  startLink(): void {
    const statusEmitter = this.statusEmitter;
    if (!statusEmitter || !this.party().length) {
      console.error("No statusEmitter or invalid party length")
      return;
    }

    const partner = new CableTradePartner({
      party: () => ({ mons: this.party().map((pkmnFile) => pkmnFile.encryptedBuffer), selected: this.selected() }),
      events: {
        phase: (phase) => {
          this.phase.set(phase);
          // Back in the room, or gone: the trade is over
          if (phase !== TradePhase.Menu && phase !== TradePhase.Trading) this.unloadGame();
        },
        traded: (slot, received) => this.traded(slot, received),
        gameTrainer: (name) => (this.trainerName = name || null),
        gameParty: (mons) => {
          this.gameTrainer.set(this.trainerName);
          this.gameParty.set(mons.map((mon) => PkmnFile.fromTraded(mon)));
        },
        gameOffer: (slot) => this.gameOffer.set(slot),
        otherRoom: () =>
          this.toastService.show('Only the Trade Center is available here. Choose it at the Pokémon Center clerk.', ToastType.Warning, 6000),
        close: () => this.linkClosed(link),
      },
    });

    const link = (this.link = new CableLink(statusEmitter, partner, true));
    this.step.set(SimulatorStep.Linked);

    link.start().catch((error) => {
      if (this.link !== link) return;
      this.link = undefined;
      this.phase.set(null);
      if (this.statusEmitter) this.step.set(SimulatorStep.Party);
      this.toastService.show(String(error?.message ?? error), ToastType.Error, 4000);
      console.error(error);
    });
  }

  /**
   * The game closed the link: this session's link stops first, its emitter with it, and only then is a new
   * session asked for. A link left running would act on the next session's statuses, e.g. answer its
   * AwaitPlayerSettings before START is pressed.
   */
  private async linkClosed(link: CableLink): Promise<void> {
    if (this.link !== link) return;
    this.statusEmitter = undefined;
    await this.stopLink();
    this.renewSessionSubject.next();
  }

  private async stopLink(): Promise<void> {
    const link = this.link;
    this.link = undefined;
    this.phase.set(null);
    this.trainerName = null;
    this.unloadGame();
    await link?.stop();
  }

  // Empties the Game Boy's side of the trade screen
  private unloadGame(): void {
    this.gameTrainer.set(null);
    this.gameParty.set([]);
    this.gameOffer.set(null);
  }

  private traded(slot: number, received: Uint8Array): void {
    const pkmnFile = PkmnFile.fromTraded(received);
    this.party.update((party) => party.map((old, i) => (i === slot ? pkmnFile : old)));
    this.toastService.show(`Received ${pkmnFile.pokemonName}`, ToastType.Info, 4000);
  }
}
