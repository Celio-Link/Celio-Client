import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { VerticalStepsComponent } from '../../component/verticalSteps/verticalSteps.component';
import { StepComponent, StepState } from '../../component/verticalSteps/step.component';
import { OnlineController } from './online.controller';
import { TextBoxComponent } from '../../component/textBox/textBox.component';


// The steps of the Online flow, in order. 'linked' means all steps are done.
export enum OnlineStep {
  Connect = 'connect',
  Session = 'session',
  Waiting = 'waiting',
  Start = 'start',
  Linked = 'linked',
}

export const ONLINE_STEPS = [OnlineStep.Connect, OnlineStep.Session, OnlineStep.Waiting, OnlineStep.Start] as const;

// Position of a step in the flow, for comparing steps
export function onlineStepIndex(step: OnlineStep): number {
  return step === OnlineStep.Linked ? ONLINE_STEPS.length : ONLINE_STEPS.indexOf(step);
}

@Component({
  selector: 'celio-online-panel',
  imports: [TileFrameComponent, VerticalStepsComponent, StepComponent, TextBoxComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 min-w-0' },
  template: `
      <celio-tile-frame heading="Online Link">
          @if (controller.sessionId(); as sessionId) {
              <div class="flex flex-wrap items-center gap-x-3 font-Gen3 text-2xl">
                  <span>Session ID: <span class="select-all">{{ sessionId }}</span></span>
                  <button type="button" class="btn btn-sm btn-ghost text-2xl" (click)="controller.copySessionId()">
                      Copy
                  </button>
              </div>
          }
          <celio-vertical-steps class="w-full pt-2">
              <celio-step label="Connect a device" [state]="stepState(OnlineStep.Connect)">
                  <celio-text-box class="mt-auto" text="Waiting for a device to connect to the browser"
                                  [waiting]="true"/>
              </celio-step>
              <celio-step label="Join session" [state]="stepState(OnlineStep.Session)">
                  <div class="box box-fine waiting relative mt-auto min-h-[calc(2lh+15px+20px)] font-Gen3 text-2xl">
                      <!-- Bobbing arrow in the lower right corner, like the game's "continue" marker -->
                      <img src="../../../public/assets/down_arrow.png" alt=""
                           class="animate-bob image-pixelated pointer-events-none absolute right-2 bottom-3 h-3.5 w-3.5"/>
                      <div class="@container">
                          <div class="flex flex-col @lg:flex-row">
                              <div class="card rounded-box grid min-w-0 grow place-items-center @lg:basis-0">
                                  <div class="join w-full max-w-50">
                                      <input
                                              #players
                                              type="number"
                                              min="2"
                                              max="4"
                                              enterkeyhint="go"
                                              autocomplete="off"
                                              autocorrect="off"
                                              autocapitalize="off"
                                              spellcheck="false"
                                              placeholder="Players: 2"
                                              class="input join-item min-w-0 flex-1 font-Gen3 text-2xl"
                                              (keydown.enter)="controller.createSession(players.valueAsNumber || 2)"/>
                                      <button type="button" class="btn join-item shrink-0 px-4 text-2xl"
                                              (click)="controller.createSession(players.valueAsNumber || 2)">Create
                                      </button>
                                  </div>
                              </div>
                              <div class="divider @lg:divider-horizontal">
                                  <div class="font-Gen3 text-4xl">OR</div>
                              </div>
                              <div class="card rounded-box grid min-w-0 grow place-items-center @lg:basis-0">
                                  <div class="join w-full max-w-50">
                                      <input
                                              #sessionId
                                              type="text"
                                              enterkeyhint="go"
                                              autocomplete="off"
                                              autocorrect="off"
                                              autocapitalize="off"
                                              spellcheck="false"
                                              placeholder="Session Id"
                                              class="input join-item min-w-0 flex-1 font-Gen3 text-2xl"
                                              (keydown.enter)="controller.joinSession(sessionId.value.trim())"/>
                                      <button type="button" class="btn join-item shrink-0 px-4 text-2xl"
                                              (click)="controller.joinSession(sessionId.value.trim())">Join
                                      </button>
                                  </div>
                              </div>
                          </div>
                      </div>
                  </div>
              </celio-step>
              <celio-step label="Wait for players" [state]="stepState(OnlineStep.Waiting)">
                  <celio-text-box class="mt-auto" text="Waiting for Players" [waiting]="true"/>
              </celio-step>
              <celio-step label="Ready" [state]="stepState(OnlineStep.Start)">
                  <celio-text-box class="mt-auto" text="Link established! If you haven't already, connect the
            Link-Cable to your Gameboy Advance and talk to the Pokémon Center clerk."/>
              </celio-step>
          </celio-vertical-steps>
      </celio-tile-frame>
  `,
})

export class OnlinePanelComponent {
  protected readonly controller = inject(OnlineController);

  // How a step looks, derived from the controller's current step. Reads a signal, so the
  // panel re-renders whenever the controller moves the step.
  protected readonly OnlineStep = OnlineStep;

  protected stepState(step: OnlineStep): StepState {
    const current = onlineStepIndex(this.controller.step());
    const index = onlineStepIndex(step);
    if (index < current) return StepState.Done;
    return index === current ? StepState.Active : StepState.Todo;
  }
}

