import { ChangeDetectionStrategy, Component, computed, contentChild, input, TemplateRef } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

export interface TileContext<T> {
  $implicit: T;
  index: number;
}

interface PlacedSlot<T> {
  value: T;
  index: number;
}

/**
 * How the slots are split between the left and right column:
 * - 'alternate':  1st left, 2nd right, 3rd left, 4th right. 2 slots give one panel per side,
 *                 3 split the left side and 4 split both sides.
 * - 'left-panel': the content marked `left` gets the whole left column, all slots share the right one.
 *                 For modes with one local panel (e.g. the device connection) and remote players.
 */
export enum TileArrangement {
  Alternate = 'alternate',
  LeftPanel = 'left-panel',
}

/**
 * Mode-independent page layout: one center panel with the player panels around it.
 *
 * Usage:
 *   <celio-tiled-layout [slots]="seats" [arrangement]="TileArrangement.LeftPanel">
 *     <ng-template #tile let-seat> ...panel for one slot... </ng-template>
 *     <my-mode-panel center />
 *     <my-local-panel left />   <!-- only with 'left-panel' -->
 *   </celio-tiled-layout>
 *
 * Phones: center panel first, then the left panel, then the slots in order, one per row (two per row from sm).
 * The columns use `display: contents` there, so panels are only rearranged by CSS and
 * never re-created when the screen size changes.
 */
@Component({
  selector: 'celio-tiled-layout',
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'grid flex-1 grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-[1fr_minmax(22rem,1.6fr)_1fr]',
  },
  template: `
    <div class="contents md:flex md:flex-col md:gap-4">
      @if (arrangement() === TileArrangement.LeftPanel) {
        <div class="flex min-h-40 min-w-0 md:flex-1">
          <ng-content select="[left]" />
        </div>
      }
      @for (slot of left(); track slot.index) {
        <ng-container *ngTemplateOutlet="slotTile; context: { $implicit: slot }" />
      }
    </div>

    <div class="order-first flex min-w-0 sm:col-span-2 md:order-none md:col-span-1">
      <ng-content select="[center]" />
    </div>

    <div class="contents md:flex md:flex-col md:gap-4">
      @for (slot of right(); track slot.index) {
        <ng-container *ngTemplateOutlet="slotTile; context: { $implicit: slot }" />
      }
    </div>

    <ng-template #slotTile let-slot>
      <div class="flex min-h-40 min-w-0 md:flex-1" [style.order]="slot.index + 1">
        <ng-container *ngTemplateOutlet="tile(); context: { $implicit: slot.value, index: slot.index }" />
      </div>
    </ng-template>
  `,
})
export class TiledLayoutComponent<T> {
  readonly slots = input.required<readonly T[]>();
  readonly arrangement = input<TileArrangement>(TileArrangement.Alternate);
  protected readonly TileArrangement = TileArrangement;
  protected readonly tile = contentChild.required<TemplateRef<TileContext<T>>>('tile');

  private readonly placed = computed<PlacedSlot<T>[]>(() =>
    this.slots().map((value, index) => ({ value, index })),
  );
  private readonly isLeft = computed(() =>
    this.arrangement() === TileArrangement.LeftPanel
      ? () => false
      : (index: number) => index % 2 === 0,
  );
  protected readonly left = computed(() => this.placed().filter((s) => this.isLeft()(s.index)));
  protected readonly right = computed(() => this.placed().filter((s) => !this.isLeft()(s.index)));
}
