import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DeviceSelectionComponent } from '../../component/panel/deviceSelection/deviceSelection.component';
import { LocalPanelComponent } from './local-panel.component';
import { LocalController } from './local.controller';


@Component({
  selector: 'celio-local-page',
  imports: [DeviceSelectionComponent, LocalPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [LocalController],
  host: { class: 'grid flex-1 grid-cols-1 gap-4 lg:grid-cols-3' },
  template: `
    @for (seat of controller.seats; track seat.index) {
      <!-- The link between the players, in the middle -->
      @if (seat.index === 1) {
        <celio-local-panel />
      }
      <!-- Inactive until the player before is connected: greyed out, and inert so it can't be clicked or tabbed into -->
      <div class="flex min-h-40 min-w-0" [inert]="!controller.isActive(seat)">
        <celio-device-selection [player]="seat.index" [heading]="'Player ' + (seat.index + 1)"
                                [inactive]="!controller.isActive(seat)"
                                (emitStatusEmitter)="controller.selectDevice(seat, $event)"
                                (deviceDisconnect)="controller.disconnectDevice(seat)" />
      </div>
    }
  `,
})
export class LocalPageComponent {
  protected readonly controller = inject(LocalController);
}
