import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { PkmnFile, StatSpread } from '../../shared/trade/pkmnFile';
import { PARTY_SIZE } from './simulator.controller';

const ICON_URL = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/versions/generation-vii/icons/';

// The stats as the summary screen lists them
const STAT_ROWS: readonly { key: keyof StatSpread; label: string }[] = [
  { key: 'hp', label: 'HP' },
  { key: 'attack', label: 'ATTACK' },
  { key: 'defense', label: 'DEFENSE' },
  { key: 'spAttack', label: 'SP. ATK' },
  { key: 'spDefense', label: 'SP. DEF' },
  { key: 'speed', label: 'SPEED' },
];

/**
 * One party of the FireRed / LeafGreen trade menu: the trainer's name on its tab and six slots.
 * Sized in --u, one pixel of the game's sprites, which the page sets. Content goes below the party.
 * Hovering a Pokémon (or focusing it) shows its IVs and EVs.
 */
@Component({
  selector: 'celio-trade-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './trade-menu.component.css',
  imports: [NgTemplateOutlet],
  template: `
    <div class="trade-tab">{{ name() }}</div>

    <ul class="trade-party" [attr.aria-label]="label()">
      @for (pkmn of slots(); track $index; let i = $index) {
        <li>
          @if (pkmn) {
            @if (editable()) {
              <button type="button" class="trade-slot" [class.selected]="i === selected()"
                      [attr.aria-pressed]="i === selected()" [title]="pkmn.name" (click)="select.emit(i)">
                <ng-container *ngTemplateOutlet="slot; context: { $implicit: pkmn }" />
              </button>
            } @else {
              <div class="trade-slot" [class.selected]="i === selected()">
                <ng-container *ngTemplateOutlet="slot; context: { $implicit: pkmn }" />
              </div>
            }
          } @else if (editable()) {
            <button type="button" class="trade-slot" aria-label="Add Pokémon from .pk3 or .ek3 files"
                    [disabled]="locked()" (click)="add.emit()">
              <span class="trade-box">
                <span class="trade-strip trade-empty">+</span>
                <span class="trade-name"></span>
              </span>
            </button>
          } @else {
            <!-- Like the game: an empty slot shows nothing -->
            <div class="trade-slot" aria-hidden="true"><span class="trade-box trade-blank"></span></div>
          }
        </li>
      }
      @if (placeholder() && !party().length) {
        <li class="trade-placeholder">{{ placeholder() }}</li>
      }
    </ul>

    <ng-content />

    <ng-template #slot let-pkmn>
      <span class="trade-box">
        <span class="trade-strip">
          @if (!pkmn.isEgg) {
            <span class="trade-level">{{ pkmn.level }}</span>
          }
        </span>
        <span class="trade-name">{{ pkmn.nickname }}</span>
      </span>
      <img class="trade-icon" [src]="icon(pkmn)" alt="" (error)="hideIcon($event)" />
      <span class="sr-only">{{ pkmn.pokemonName }}, level {{ pkmn.level }}</span>
      @let ivs = pkmn.ivs;
      @let evs = pkmn.evs;
      <span class="trade-stats" role="tooltip">
        <span></span><span class="trade-stats-head">IV</span><span class="trade-stats-head">EV</span>
        @for (row of statRows; track row.key) {
          <span>{{ row.label }}</span><span>{{ ivs[row.key] }}</span><span>{{ evs[row.key] }}</span>
        }
      </span>
    </ng-template>
  `,
})
export class TradeMenuComponent {
  readonly name = input.required<string>();
  readonly label = input.required<string>();
  readonly party = input.required<readonly PkmnFile[]>();
  readonly selected = input<number | null>(null);
  /** The slots choose the offered Pokémon, and empty ones add Pokémon. */
  readonly editable = input(false);
  /** No Pokémon can be added. */
  readonly locked = input(false);
  /** Shown in the party box while it is empty. */
  readonly placeholder = input<string>();

  readonly select = output<number>();
  readonly add = output<void>();

  protected readonly statRows = STAT_ROWS;

  // Six slots, the empty ones null
  protected readonly slots = computed<(PkmnFile | null)[]>(() =>
    Array.from({ length: PARTY_SIZE }, (_, i) => this.party()[i] ?? null));

  protected icon(pkmn: PkmnFile): string {
    return `${ICON_URL}${pkmn.isEgg ? 'egg' : pkmn.pokemonId}.png`;
  }

  // No icon for this one: the slot shows without it
  protected hideIcon(event: Event): void {
    (event.target as HTMLImageElement).hidden = true;
  }
}
