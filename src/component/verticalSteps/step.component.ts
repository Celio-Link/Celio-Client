import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

// done: finished, shows a check mark. active: the current step. todo: not reached yet.
export type StepState = 'done' | 'active' | 'todo';

// One step of <celio-vertical-steps>: the label next to the circle, and below it the
// projected UI, shown only while the step is active.
@Component({
  selector: 'celio-step',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'step',
    role: 'listitem',
    '[class.step-primary]': "state() !== 'todo'",
    '[attr.data-content]': 'marker()',
    '[attr.aria-current]': "state() === 'active' ? 'step' : null",
  },
  template: `
    <div class="step-body flex min-w-0 flex-col gap-2 pb-6">
      <span class="font-Gen3 text-2xl leading-8" [class.opacity-60]="state() === 'todo'">{{ label() }}</span>
      <!-- The step's UI only shows while it is the current step. Angular still creates
           projected components up front, so they keep their state while hidden. -->
      @if (state() === 'active') {
        <ng-content />
      }
    </div>
  `,
})
export class StepComponent {
  readonly label = input.required<string>();
  readonly state = input<StepState>('todo');
  // Text in the circle instead of the step number
  readonly icon = input<string>();

  protected readonly marker = computed(() => this.icon() ?? (this.state() === 'done' ? '✓' : null));
}
