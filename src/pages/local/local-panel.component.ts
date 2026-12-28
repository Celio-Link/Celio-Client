import {ChangeDetectionStrategy, Component, computed, inject} from '@angular/core';
import {TileFrameComponent} from '../../layout/tile-frame.component';
import {TextBoxComponent} from '../../component/textBox/textBox.component';
import {LocalController, LocalLinkState} from './local.controller';

// The panel between the players, like theirs: each player's connection, Start in the middle and the link's state below
@Component({
  selector: 'celio-local-panel',
  imports: [TileFrameComponent, TextBoxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex min-h-40 min-w-0' },
  template: `
    <celio-tile-frame heading="Local Link">
      <ul class="mt-2 flex flex-col gap-1 font-Gen3 text-2xl">
        @for (seat of controller.seats; track seat.index) {
          <li class="flex items-center gap-2 whitespace-nowrap">
            <span class="h-2.5 w-2.5 shrink-0 rounded-full"
                  [class.bg-success]="!!seat.device()" [class.bg-base-300]="!seat.device()"></span>
            <span>Player {{ seat.index + 1 }}</span>
            <span class="sr-only">{{ seat.device() ? 'connected' : 'no device' }}</span>
          </li>
        }
      </ul>

      <!-- Once linked the text box says so: the button is gone, its space stays -->
      <div class="flex flex-1 items-center justify-center py-4">
        @if (controller.linkState() !== LocalLinkState.Linked) {
          <button type="button" class="btn btn-lg px-10 text-2xl"
                  [disabled]="!controller.canStart()" (click)="controller.startLink()">
            {{ buttonLabel() }}
          </button>
        }
      </div>

      <celio-text-box class="mt-auto" [text]="message()" [waiting]="waiting()" [arrow]="arrow()" />
    </celio-tile-frame>
  `,
})
export class LocalPanelComponent {
  protected readonly controller = inject(LocalController);
  protected readonly LocalLinkState = LocalLinkState;

  protected readonly message = computed(() => {
    const connected = this.controller.connectedCount();
    switch (this.controller.linkState()) {
      case LocalLinkState.Linked:
        return 'Link is ready!';
      default:
        return connected < 2 ? 'Connect two devices to link them' : `${connected} devices are ready. Press Start to link them.`;
    }
  });

  protected readonly waiting = computed(() => (this.controller.linkState() === LocalLinkState.Idle && this.controller.connectedCount() < 2));

  protected readonly arrow = computed(() => (this.controller.connectedCount() >= 2 ) && this.controller.linkState() != LocalLinkState.Linked);

  protected readonly buttonLabel = computed(() => {
    switch (this.controller.linkState()) {
      default:
        return 'Start';
    }
  });
}
