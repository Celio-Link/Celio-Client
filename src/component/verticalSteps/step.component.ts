import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

// done: finished, shows a check mark. active: the current step. todo: not reached yet.
export enum StepState {
  Done = 'done',
  Active = 'active',
  Todo = 'todo',
}

// One step of <celio-vertical-steps>: the label next to the circle, and below it the
// projected UI, shown only while the step is active.
@Component({
  selector: 'celio-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'step',
    role: 'listitem',
    '[class.step-primary]': "state() !== StepState.Todo",
    '[attr.data-content]': 'marker()',
    '[attr.aria-current]': "state() === StepState.Active ? 'step' : null",
  },
  template: `
    <div class="step-body flex min-w-0 flex-col gap-2 pb-6">
      <span class="font-Gen3 text-2xl leading-8" [class.opacity-60]="state() === StepState.Todo">{{ label() }}</span>
      <!-- The step's UI only shows while it is the current step. Angular still creates
           projected components up front, so they keep their state while hidden. -->
      @if (state() === StepState.Active) {
        <ng-content />
      }
    </div>
  `,
})
export class StepComponent {
  readonly label = input.required<string>();
  readonly state = input<StepState>(StepState.Todo);
  protected readonly StepState = StepState;
  // Text in the circle instead of the step number
  readonly icon = input<string>();

  protected readonly marker = computed(() => this.icon() ?? (this.state() === StepState.Done ? '✓' : null));
}
