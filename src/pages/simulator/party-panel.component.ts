import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { TextBoxComponent } from '../../component/textBox/textBox.component';
import { WizardMessage } from '../../component/panel/deviceSelection/deviceWizard/deviceWizard.abstract';
import { TradeMenuComponent } from './trade-menu.component';
import { PARTY_SIZE, SimulatorController, SimulatorStep } from './simulator.controller';
import { TradePhase } from '../../shared/trade/cableTrade';

// The name the simulated partner sends as its trainer name
const PARTNER_NAME = 'CELIO';

/**
 * The trade screen, drawn like the FireRed / LeafGreen trade menu: the Game Boy's party once its game
 * is in the trade menu, and the simulated partner's from .pk3 / .ek3 files, dropped anywhere on the
 * screen or added from an empty slot. Received Pokémon take the traded one's place and can be saved.
 */
@Component({
  selector: 'celio-party-panel',
  imports: [TileFrameComponent, TextBoxComponent, TradeMenuComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 min-w-0' },
  styleUrl: './party-panel.component.css',
  template: `
    <celio-tile-frame heading="Trade Simulator">
      <div class="trade-screen mt-2" [class.drop-over]="dragOver()"
           (dragover)="onDragOver($event)" (dragleave)="dragOver.set(false)" (drop)="onDrop($event)">
        <div class="trade-menus">
          <!-- Like the real game: CELIO on the left, the Game Boy on the right -->
          <celio-trade-menu [name]="partnerName" label="The partner's party" [party]="controller.party()"
                            [selected]="controller.selected()" [editable]="true" [locked]="linked()"
                            (select)="controller.select($event)" (add)="files.click()">
            <div class="trade-actions">
              <button type="button" class="trade-button" [disabled]="!selectedPkmn()"
                      (click)="controller.download(controller.selected())">SAVE</button>
              <button type="button" class="trade-button" [disabled]="!selectedPkmn() || linked()"
                      (click)="controller.remove(controller.selected())">REMOVE</button>
              @if (controller.step() === SimulatorStep.Party) {
                <button type="button" class="trade-button" [disabled]="!controller.party().length"
                        (click)="controller.startLink()">START</button>
              }
            </div>
          </celio-trade-menu>

          <celio-trade-menu [name]="controller.gameTrainer() ?? 'GBA'" label="Your Game Boy's party"
                            [party]="controller.gameParty()" [selected]="controller.gameOffer()"
                            placeholder="Waiting for Partner party" />
        </div>
      </div>
      <input #files type="file" accept=".pk3,.ek3" multiple hidden (change)="onPicked($event)">

      <celio-text-box class="mt-2" [text]="message().text" [waiting]="message().waiting ?? false" [arrow]="message().arrow ?? false" />
    </celio-tile-frame>
  `,
})
export class PartyPanelComponent {
  protected readonly controller = inject(SimulatorController);
  protected readonly SimulatorStep = SimulatorStep;
  protected readonly partnerName = PARTNER_NAME;
  protected readonly dragOver = signal(false);

  protected readonly selectedPkmn = computed(() => this.controller.party()[this.controller.selected()] ?? null);
  protected readonly full = computed(() => this.controller.party().length >= PARTY_SIZE);
  protected readonly linked = computed(() => this.controller.step() === SimulatorStep.Linked);

  protected readonly message = computed<WizardMessage>(() => {
    const empty = !this.controller.party().length;
    switch (this.controller.step()) {
      case SimulatorStep.Connect:
        return { text: 'Waiting for a device to connect to the browser', waiting: true };
      case SimulatorStep.Party:
        return empty
          ? { text: 'Please drop the .pk3 or .ek3 files you would like to trade.', arrow: true }
          : { text: 'Press START when you are ready.', arrow: true };
      case SimulatorStep.Linked:
        switch (this.controller.phase()) {
          case TradePhase.Linkup: return { text: 'Linking up with your game', waiting: true };
          case TradePhase.Room: return { text: 'Please take a seat at the table.'};
          case TradePhase.Menu: return { text: 'The highlighted Pokémon in the browser will be traded.'};
          case TradePhase.Trading: return { text: 'Trading', waiting: true };
          default: return { text: 'Link mode is ready. Talk to the Pokémon Center clerk upstairs.' };
        }
    }
  });

  protected onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dragOver.set(!this.full() && !this.linked());
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragOver.set(false);
    if (this.full() || this.linked()) return;
    this.controller.addFiles(Array.from(event.dataTransfer?.files ?? []));
  }

  protected onPicked(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.controller.addFiles(files);
  }
}
