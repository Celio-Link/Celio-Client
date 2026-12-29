import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FLAVORS } from '../../shared/blender/pokeblock';
import { BerryIconComponent } from './berry-icon.component';
import { BlenderController, TRAINERS } from './blender.controller';

// The color a Pokéblock gets from each flavor
const FLAVOR_COLORS = ['#f85030', '#5070f0', '#f078b0', '#38b048', '#e8c020'];
const STRONGEST_FLAVOR = 40;

/**
 * The three players who can join the game's at the blender. The ones with a berry are emulated. While one's berry is being
 * chosen, the box shows the one pointed at, or else the one chosen so far, with its flavors.
 */
@Component({
  selector: 'celio-blender-players',
  imports: [BerryIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'players', role: 'group', 'aria-label': 'Emulated players' },
  styleUrl: './blender-players.component.css',
  template: `
    @for (trainer of trainers; track trainer.id; let i = $index) {
      @let berry = controller.berries()[i];
      <div class="player panel-box font-Gen3 text-2xl" [class.choosing]="choosing() === i" [class.empty]="!berry">
        <button type="button" class="player-berry" [disabled]="!controller.canChoose(i)"
                [attr.aria-label]="trainer.name + ': ' + (berry ? berry.name + ' BERRY, change' : 'choose a BERRY')"
                [attr.aria-expanded]="choosing() === i" (click)="choosing.set(choosing() === i ? null : i)">
          @let shown = choosing() === i ? (controller.preview() ?? berry) : berry;
          @if (shown) {
            <celio-berry-icon [itemId]="shown.itemId" />
          } @else {
            <span class="no-berry" aria-hidden="true">+</span>
          }
          <span class="player-name min-w-0">
            <span class="block">{{ trainer.name }}</span>
            <span class="player-choice block text-xl leading-5">{{ shown?.name ?? 'Add BERRY' }}</span>
          </span>
          @if (choosing() === i) {
            <span class="flavors text-xl" aria-hidden="true">
              @for (flavor of flavors; track flavor; let f = $index) {
                <span>{{ flavor }}</span>
                <span class="flavor-bar">
                  <span [style.width.%]="((shown?.flavors?.[f] ?? 0) * 100) / strongest" [style.background]="colors[f]"></span>
                </span>
                <span class="text-right">{{ shown?.flavors?.[f] ?? '-' }}</span>
              }
            </span>
          }
        </button>
        @if (berry && controller.canRemove()) {
          <button type="button" class="player-remove" [attr.aria-label]="'Remove ' + trainer.name"
                  (click)="controller.chooseBerry(i, null)">×</button>
        }
      </div>
    }
  `,
})
export class BlenderPlayersComponent {
  protected readonly controller = inject(BlenderController);
  protected readonly trainers = TRAINERS;
  protected readonly flavors = FLAVORS;
  protected readonly colors = FLAVOR_COLORS;
  protected readonly strongest = STRONGEST_FLAVOR;
  protected readonly choosing = this.controller.choosing;
}
