import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, ElementRef, inject, input, NgZone, viewChild } from '@angular/core';
import { BlenderGraphics, SCREEN_HEIGHT, SCREEN_WIDTH } from './blenderGraphics';
import { BlenderStage } from './blenderStage';

/** The blender's screen, at the Game Boy Advance's 240 x 160 pixels. The page sets --u, the size of one of them. */
@Component({
  selector: 'celio-blender-canvas',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <canvas #canvas [width]="width" [height]="height" role="img" [attr.aria-label]="label()"></canvas>
  `,
  styles: `
    canvas {
      display: block;
      width: calc(var(--u) * 240);
      height: calc(var(--u) * 160);
      image-rendering: pixelated;
    }
  `,
})
export class BlenderCanvasComponent {
  readonly stage = input.required<BlenderStage>();
  readonly label = input.required<string>();

  protected readonly width = SCREEN_WIDTH;
  protected readonly height = SCREEN_HEIGHT;
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');

  constructor() {
    const zone = inject(NgZone);
    let request = 0;
    let destroyed = false;
    inject(DestroyRef).onDestroy(() => {
      destroyed = true;
      cancelAnimationFrame(request);
    });

    afterNextRender(async () => {
      const graphics = await BlenderGraphics.load();
      if (destroyed) return;
      const context = this.canvas().nativeElement.getContext('2d')!;
      let drawn = false;
      const draw = () => {
        request = requestAnimationFrame(draw);
        if (drawn && !this.stage().needsDrawing) return;
        this.stage().draw(context, graphics, performance.now());
        drawn = true;
      };
      zone.runOutsideAngular(draw);
    });
  }
}
