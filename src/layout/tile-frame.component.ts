import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

// Shared frame for all panels of the tiled layout: menubox border (like the nav buttons)
// with an optional heading. `inactive` grays the whole panel out, e.g. for empty seats.
// `cancelable` adds a button in the upper right corner, which emits `cancel`; `cancelLabel` is its text.
@Component({
  selector: 'celio-tile-frame',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex flex-1 min-w-0 transition-[opacity,filter] duration-300',
    '[class.opacity-50]': 'inactive()',
    '[class.grayscale]': 'inactive()',
    '[attr.aria-disabled]': 'inactive() || null',
  },
  template: `
    <section class="panel-box relative flex min-w-0 flex-1 flex-col">
      @if (heading() || cancelable()) {
        <div class="flex items-center justify-between gap-2">
          <h2 class="font-Gen3 text-3xl">{{ heading() }}</h2>
          @if (cancelable()) {
            <button type="button" class="btn btn-sm btn-outline btn-error shrink-0 text-2xl" (click)="cancel.emit()">{{ cancelLabel() }}</button>
          }
        </div>
      }
      <div class="flex min-h-0 flex-1 flex-col">
        <ng-content />
      </div>
    </section>
  `,
})
export class TileFrameComponent {
  readonly heading = input<string>();
  readonly inactive = input(false);
  readonly cancelable = input(false);
  readonly cancelLabel = input('Cancel');
  readonly cancel = output<void>();
}
