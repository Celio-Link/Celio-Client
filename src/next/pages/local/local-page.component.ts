import { ChangeDetectionStrategy, Component } from '@angular/core';

// Placeholder until the tiled layout exists
@Component({
  selector: 'celio-local-page',
  template: `<div class="box box-fine font-Gen3 text-4xl">Local mode: coming soon</div>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LocalPageComponent {}
