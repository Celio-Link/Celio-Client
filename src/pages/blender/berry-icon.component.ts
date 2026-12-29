import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { BERRY_COLUMNS, BERRY_ROWS, FIRST_BERRY } from './blenderGraphics';

/** A berry's picture from the games, 48 pixels square, or --berry-scale times that: whole numbers keep its pixels even. */
@Component({
  selector: 'celio-berry-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block shrink-0',
    'aria-hidden': 'true',
    '[style.background-position]': 'position()',
  },
  template: '',
  styles: `
    :host {
      width: calc(48px * var(--berry-scale, 1));
      height: calc(48px * var(--berry-scale, 1));
      background-image: url('/assets/blender/berries.png');
      background-size: 800% 600%;
      image-rendering: pixelated;
    }
  `,
})
export class BerryIconComponent {
  readonly itemId = input.required<number>();

  protected readonly position = computed(() => {
    const index = this.itemId() - FIRST_BERRY;
    const column = index % BERRY_COLUMNS;
    const row = Math.floor(index / BERRY_COLUMNS);
    return `${(column * 100) / (BERRY_COLUMNS - 1)}% ${(row * 100) / (BERRY_ROWS - 1)}%`;
  });
}
