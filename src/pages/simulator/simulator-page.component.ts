import {ChangeDetectionStrategy, Component, inject, viewChild} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { DeviceSelectionComponent } from '../../component/panel/deviceSelection/deviceSelection.component';
import { PartyPanelComponent } from './party-panel.component';
import { SimulatorController } from './simulator.controller';

// Device Connection on the left, like the Online page, and the simulated partner's party beside it
@Component({
  selector: 'celio-simulator-page',
  imports: [TileFrameComponent, DeviceSelectionComponent, PartyPanelComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [SimulatorController],
  host: { class: 'grid flex-1 grid-cols-1 gap-4 md:grid-cols-[1fr_minmax(22rem,2.6fr)]' },
  template: `
    <div class="flex min-h-40 min-w-0">
      <celio-tile-frame heading="Device Connection">
        <celio-device-selection #deviceSelection (emitStatusEmitter)="controller.selectDevice($event)"
                                (deviceDisconnect)="controller.disconnectDevice()" />
      </celio-tile-frame>
    </div>

    <celio-party-panel />
  `,
})
export class SimulatorPageComponent {
  protected readonly controller = inject(SimulatorController);
  private readonly deviceSelection = viewChild.required<DeviceSelectionComponent>('deviceSelection');

  constructor() {
    this.controller.renewSession$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.deviceSelection().renewSession());
  }
}
