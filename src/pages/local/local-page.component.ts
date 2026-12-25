import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { DeviceSelectionComponent } from '../../component/panel/deviceSelection/deviceSelection.component';
import { LocalPanelComponent } from './local-panel.component';
import { LocalController } from './local.controller';

/**
 * The Local Link status in a slim panel on top, the four players in line below it, each with the
 * page's full height. Narrower screens put the players two by two, phones one below the other.
 * Players connect in order: each becomes active once the one before is connected.
 */
@Component({
  selector: 'celio-local-page',
  imports: [TileFrameComponent, DeviceSelectionComponent, LocalPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [LocalController],
  host: { class: 'flex flex-1 flex-col gap-4' },
  template: `
    <celio-local-panel />

    <div class="grid flex-1 grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      @for (seat of controller.seats; track seat.index) {
        <!-- Inactive until the player before is connected: greyed out, and inert so it can't be clicked or tabbed into -->
        <div class="flex min-h-40 min-w-0" [inert]="!controller.isActive(seat)">
          <celio-tile-frame [heading]="'Player ' + (seat.index + 1)" [inactive]="!controller.isActive(seat)">
            <celio-device-selection [player]="seat.index"
                                    (emitStatusEmitter)="controller.selectDevice(seat, $event)"
                                    (deviceDisconnect)="controller.disconnectDevice(seat)" />
          </celio-tile-frame>
        </div>
      }
    </div>
  `,
})
export class LocalPageComponent {
  protected readonly controller = inject(LocalController);
}
