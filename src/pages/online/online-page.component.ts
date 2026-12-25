import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TileArrangement, TiledLayoutComponent } from '../../layout/tiled-layout.component';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { OnlinePanelComponent } from './online-panel.component';
import { OnlinePlayerPanelComponent } from './online-player-panel.component';
import { DeviceSelectionComponent } from '../../component/panel/deviceSelection/deviceSelection.component';
import { OnlineController } from './online.controller';

@Component({
  selector: 'celio-online-page',
  imports: [TiledLayoutComponent, TileFrameComponent, OnlinePanelComponent, OnlinePlayerPanelComponent, DeviceSelectionComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [OnlineController],
  host: { class: 'flex flex-1 flex-col' },
  template: `
    <celio-tiled-layout [slots]="controller.players()" [arrangement]="TileArrangement.LeftPanel">
      <celio-tile-frame left heading="Device Connection">
        <celio-device-selection (emitStatusEmitter)="controller.selectDevice($event)"
                                (deviceDisconnect)="controller.disconnectDevice()" />
      </celio-tile-frame>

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
}
