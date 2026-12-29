import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { FLAVORS, PokeblockColor } from '../../shared/blender/pokeblock';
import { BerryIconComponent } from './berry-icon.component';
import { BlendResult } from './blender.controller';

const COLORS = Object.values(PokeblockColor);

/** The games' "RESULTS OF BLENDING": who hit how well, the game's speed and time, and the Pokéblock. */
@Component({
  selector: 'celio-blend-result',
  imports: [BerryIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'panel-box block font-Gen3 text-2xl' },
  template: `
    <h3 class="text-center text-3xl">RESULTS OF BLENDING</h3>

    <table class="w-full">
      <thead>
        <tr>
          <th scope="col"><span class="sr-only">Player</span></th>
          <th scope="col"><span class="symbol symbol-best"></span><span class="sr-only">Best</span></th>
          <th scope="col"><span class="symbol symbol-good"></span><span class="sr-only">Good</span></th>
          <th scope="col"><span class="symbol symbol-miss"></span><span class="sr-only">Missed</span></th>
        </tr>
      </thead>
      <tbody>
        @for (rank of result().ranking; track $index) {
          <tr>
            <th scope="row" class="text-left font-normal">
              <span class="flex items-center gap-2 whitespace-nowrap">
                {{ $index + 1 }}. {{ rank.name }}
                <!-- Rows as tall as the text, so four players fit over the blender -->
                <celio-berry-icon class="-my-2" [itemId]="rank.berry.itemId" />
                <span class="hidden sm:inline">{{ rank.berry.name }}</span>
              </span>
            </th>
            <td>{{ rank.hits.best }}</td>
            <td>{{ rank.hits.good }}</td>
            <td>{{ rank.hits.miss }}</td>
          </tr>
        }
      </tbody>
    </table>

    <dl class="mt-1">
      <div class="flex justify-between gap-4"><dt>MAXIMUM SPEED</dt><dd>{{ speed() }} RPM</dd></div>
      <div class="flex justify-between gap-4"><dt>TIME</dt><dd>{{ time() }}</dd></div>
    </dl>

    @let pokeblock = result().pokeblock;
    <div class="mt-2 flex items-center gap-4 border-t-2 border-current/20 pt-3">
      <span class="pokeblock" aria-hidden="true" [style.background-position-x.px]="pokeblockOffset()"></span>
      <div class="min-w-0">
        <p>{{ pokeblock.color }} POKéBLOCK was made!</p>
        <p>The level is {{ pokeblock.level }}, and the feel is {{ pokeblock.feel }}.</p>
        <p class="text-xl opacity-80">{{ flavors() }}</p>
      </div>
    </div>
  `,
  styles: `
    table th:not(:first-child),
    td {
      width: 2.5rem;
      text-align: right;
    }
    @media (min-width: 640px) {
      table th:not(:first-child),
      td {
        width: 3.25rem;
      }
    }

    /* The games' symbols, at twice their size */
    .symbol {
      display: inline-block;
      width: 32px;
      height: 32px;
      background: url('/assets/blender/sprites.png') -128px -128px / 256px 256px;
      image-rendering: pixelated;
      vertical-align: middle;
    }
    .symbol-miss {
      background-position-x: -160px;
    }
    .symbol-best {
      background-position-x: -192px;
    }

    .pokeblock {
      flex: none;
      width: 48px;
      height: 48px;
      background: url('/assets/blender/pokeblocks.png') 0 0 / auto 48px;
      image-rendering: pixelated;
    }
  `,
})
export class BlendResultComponent {
  readonly result = input.required<BlendResult>();

  protected readonly speed = computed(() => (this.result().maxRpm / 100).toFixed(2));

  // The games count 60 frames a second
  protected readonly time = computed(() => {
    const seconds = Math.floor(this.result().frames / 60);
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${pad(Math.floor(seconds / 60))} min. ${pad(seconds % 60)} sec.`;
  });

  protected readonly pokeblockOffset = computed(() => COLORS.indexOf(this.result().pokeblock.color) * -48);

  protected readonly flavors = computed(() => {
    const { flavors } = this.result().pokeblock;
    if (!flavors) return 'Three flavors at random, different ones for each player.';
    return FLAVORS.map((flavor, i) => ({ flavor, level: flavors[i] }))
      .filter(({ level }) => level > 0)
      .map(({ flavor, level }) => `${flavor} ${level}`)
      .join(', ');
  });
}
