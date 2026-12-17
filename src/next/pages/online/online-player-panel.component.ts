import { ChangeDetectionStrategy, Component, computed, input, WritableSignal } from '@angular/core';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { TextBoxComponent } from '../../../component/textBox/textBox.component';
import { PlayerState } from '../../../services/playersession.service';

const STATE_LABELS: Record<PlayerState, string> = {
  [PlayerState.Empty]: 'Empty slot',
  [PlayerState.WaitForPlayer]: 'Waiting for player to connect',
  [PlayerState.Connected]: 'Player has joined the session',
  [PlayerState.WaitForHandshake]: 'Waiting for handshake',
  [PlayerState.HandshakeReceived]: 'Handshake received!',
  [PlayerState.LinkConnected]: 'Linked!',
  [PlayerState.Reconnecting]: 'Reconnecting...',
  [PlayerState.Disconnected]: 'Player has disconnected, rejoin possible',
};

// States that wait for something, shown with animated dots
const WAITING_STATES: ReadonlySet<PlayerState> = new Set([PlayerState.WaitForPlayer, PlayerState.WaitForHandshake]);

export interface OnlinePlayer {
  slot: number;
  state: WritableSignal<PlayerState>;
  isYou: boolean;
}

@Component({
  selector: 'celio-online-player-panel',
  imports: [TileFrameComponent, TextBoxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 min-w-0' },
  template: `
    <celio-tile-frame [heading]="heading()" [inactive]="player().state() === PlayerState.Empty">
      @if (player().state() === PlayerState.Empty) {
        <p class="grid flex-1 place-items-center font-Gen3 text-2xl opacity-60">{{ stateLabel() }}</p>
      } @else {
        <celio-text-box class="mt-auto" [text]="stateLabel()" [waiting]="waiting()" />
      }
    </celio-tile-frame>
  `,
})
export class OnlinePlayerPanelComponent {
  readonly player = input.required<OnlinePlayer>();

  protected readonly heading = computed(() => {
    const { slot, isYou } = this.player();
    return `Player ${slot + 1}${isYou ? ' (You)' : ''}`;
  });
  protected readonly stateLabel = computed(() => STATE_LABELS[this.player().state()]);
  protected readonly waiting = computed(() => WAITING_STATES.has(this.player().state()));
  protected readonly PlayerState = PlayerState;
}
