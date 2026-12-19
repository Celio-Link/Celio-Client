import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Vertical daisyUI steps where each step has a label and an area for any UI below it.
 *
 * Usage:
 *   <celio-vertical-steps>
 *     <celio-step label="Join a session" [state]="StepState.Active"> ...UI... </celio-step>
 *     <celio-step label="Start link" />
 *   </celio-vertical-steps>
 *
 * The steps must be direct children, since daisyUI connects them with sibling selectors.
 * The layout fixes for steps of different heights live in styles.css (.content-steps).
 */
@Component({
  selector: 'celio-vertical-steps',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'steps steps-vertical content-steps', role: 'list' },
  template: `<ng-content />`,
})
export class VerticalStepsComponent {}
