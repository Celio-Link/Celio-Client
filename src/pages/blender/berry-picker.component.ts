import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { BERRIES, Berry } from '../../shared/blender/berries';
import { FLAVORS } from '../../shared/blender/pokeblock';
import { BerryIconComponent } from './berry-icon.component';

/**
 * Choosing a berry to blend. The game doesn't know the simulated players' bags, so all of them are in there. What the one
 * pointed at tastes like is shown in the player's box.
 */
@Component({
  selector: 'celio-berry-picker',
  imports: [BerryIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './berry-picker.component.css',
  template: `
    <div class="berry-grid" role="group" aria-label="Berries" (mouseleave)="preview.emit(null)" (focusout)="preview.emit(null)">
      @for (berry of berries; track berry.itemId) {
        <button type="button" class="berry" [class.selected]="berry === selected()"
                [attr.aria-pressed]="berry === selected()" [attr.aria-label]="describe(berry)"
                (mouseenter)="preview.emit(berry)" (focus)="preview.emit(berry)" (click)="choose.emit(berry)">
          <celio-berry-icon [itemId]="berry.itemId" />
        </button>
      }
    </div>
  `,
})
export class BerryPickerComponent {
  /** The one chosen so far. */
  readonly selected = input<Berry | null>(null);
  /** The one pointed at. */
  readonly preview = output<Berry | null>();
  readonly choose = output<Berry>();

  protected readonly berries = BERRIES;

  protected describe({ name, flavors }: Berry): string {
    const tastes = FLAVORS.flatMap((flavor, i) => (flavors[i] ? [`${flavor.toLowerCase()} ${flavors[i]}`] : []));
    return `${name} BERRY, ${tastes.join(', ')}`;
  }
}
