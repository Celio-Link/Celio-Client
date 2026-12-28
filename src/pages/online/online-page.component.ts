import { ChangeDetectionStrategy, Component, inject, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TileArrangement, TiledLayoutComponent } from '../../layout/tiled-layout.component';
import { OnlinePanelComponent } from './online-panel.component';
import { OnlinePlayerPanelComponent } from './online-player-panel.component';
import { DeviceSelectionComponent } from '../../component/deviceSelection/deviceSelection.component';
import { OnlineController } from './online.controller';

@Component({
  selector: 'celio-online-page',
  imports: [TiledLayoutComponent, OnlinePanelComponent, OnlinePlayerPanelComponent, DeviceSelectionComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [OnlineController],
  host: { class: 'flex flex-1 flex-col' },
  template: `
    <celio-tiled-layout [slots]="controller.players()" [arrangement]="TileArrangement.LeftPanel">
      <celio-device-selection left #deviceSelection (emitStatusEmitter)="controller.selectDevice($event)"
                              (deviceDisconnect)="controller.disconnectDevice()" />

      <ng-template #tile let-player>
        <celio-online-player-panel [player]="player" />
      </ng-template>

      <celio-online-panel center />
    </celio-tiled-layout>
  `,
})
export class OnlinePageComponent {
  protected readonly controller = inject(OnlineController);
  protected readonly TileArrangement = TileArrangement;
  private readonly deviceSelection = viewChild.required<DeviceSelectionComponent>('deviceSelection');

  constructor() {
    // An ended session took the device's StatusEmitter: its wizard starts a new one, like on the Simulator page
    this.controller.renewSession$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.deviceSelection().renewSession());
  }
}
