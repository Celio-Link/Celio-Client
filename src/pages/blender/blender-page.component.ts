import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { DeviceSelectionComponent } from '../../component/deviceSelection/deviceSelection.component';
import { BLENDER_DEVICES, BlenderController } from './blender.controller';
import { BlenderPanelComponent } from './blender-panel.component';
import { BlenderPlayersComponent } from './blender-players.component';

// Device Connection on the left, like the Simulator page, the blender beside it, and next to that the emulated players,
// or below it where there is no room
@Component({
  selector: 'celio-blender-page',
  imports: [DeviceSelectionComponent, BlenderPanelComponent, BlenderPlayersComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [BlenderController],
  host: {
    class: 'grid flex-1 grid-cols-1 gap-4 md:grid-cols-[1fr_minmax(22rem,2.6fr)] md:grid-rows-[1fr_auto] ' +
      'lg:grid-cols-[1fr_minmax(22rem,2.6fr)_minmax(14rem,1fr)] lg:grid-rows-1',
  },
  template: `
    <div class="flex min-h-40 min-w-0 md:row-span-2 lg:row-span-1">
      <celio-device-selection [allowed]="devices" (emitStatusEmitter)="controller.selectDevice($event)"
                              (deviceDisconnect)="controller.disconnectDevice()" />
    </div>

    <celio-blender-panel />

    <celio-blender-players />
  `,
})
export class BlenderPageComponent {
  protected readonly controller = inject(BlenderController);
  protected readonly devices = BLENDER_DEVICES;

  /** The route's guard: leaving the page ends the link. */
  canLeave(): boolean {
    return this.controller.confirmLeaving();
  }
}
