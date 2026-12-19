import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { TextBoxComponent } from '../../component/textBox/textBox.component';
import { LocalController, LocalLinkState } from './local.controller';

// Slim panel above the players: each player's connection, the link's state and Start
@Component({
  selector: 'celio-local-panel',
  imports: [TileFrameComponent, TextBoxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-w-0' },
  template: `
    <celio-tile-frame>
      <div class="flex flex-col gap-x-6 gap-y-2 lg:flex-row lg:items-center">
        <div class="flex shrink-0 flex-col gap-1">
          <h2 class="font-Gen3 text-3xl">Local Link</h2>
          <ul class="grid grid-cols-2 gap-x-6 gap-y-1 font-Gen3 text-2xl sm:grid-cols-4">
            @for (seat of controller.seats; track seat.index) {
              <li class="flex items-center gap-2 whitespace-nowrap">
                <span class="h-2.5 w-2.5 shrink-0 rounded-full"
                      [class.bg-success]="!!seat.device()" [class.bg-base-300]="!seat.device()"></span>
                <span>Player {{ seat.index + 1 }}</span>
                <span class="sr-only">{{ seat.device() ? 'connected' : 'no device' }}</span>
              </li>
            }
          </ul>
        </div>

        <div class="flex min-w-0 flex-1 items-center gap-4">
          <celio-text-box class="min-w-0 flex-1" [text]="message()" [waiting]="waiting()" />
          <button type="button" class="btn btn-lg shrink-0 px-10 text-2xl"
                  [disabled]="!controller.canStart()" (click)="controller.startLink()">
            {{ buttonLabel() }}
          </button>
        </div>
      </div>
    </celio-tile-frame>
  `,
})
export class LocalPanelComponent {
  protected readonly controller = inject(LocalController);

  protected readonly message = computed(() => {
    const connected = this.controller.connectedCount();
    switch (this.controller.linkState()) {
      case LocalLinkState.Starting:
        return 'Starting the link';
      case LocalLinkState.Linked:
        return 'Linked! Go to the link room in each game.';
      default:
        return connected < 2 ? 'Connect at least two devices to link them' : `${connected} devices are ready. Press Start to link them.`;
    }
  });

  protected readonly waiting = computed(() =>
    this.controller.linkState() === LocalLinkState.Starting || (this.controller.linkState() === LocalLinkState.Idle && this.controller.connectedCount() < 2));

  protected readonly buttonLabel = computed(() => {
    switch (this.controller.linkState()) {
      case LocalLinkState.Starting:
        return 'Starting...';
      case LocalLinkState.Linked:
        return 'Linked';
      default:
        return 'Start';
    }
  });
}
