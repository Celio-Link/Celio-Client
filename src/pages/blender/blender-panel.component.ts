import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { TextBoxComponent, TextBoxMessage } from '../../component/textBox/textBox.component';
import { TileFrameComponent } from '../../layout/tile-frame.component';
import { Berry } from '../../shared/blender/berries';
import { BlenderPhase } from '../../shared/blender/blenderPlayer';
import { BerryPickerComponent } from './berry-picker.component';
import { BlendResultComponent } from './blend-result.component';
import { BlenderCanvasComponent } from './blender-canvas.component';
import { BlenderController, BlenderStep, TRAINERS } from './blender.controller';

/**
 * The Berry Blender: the games' own screen with the result, and the berries in its place while one is chosen. The emulated players play by themselves.
 */
@Component({
  selector: 'celio-blender-panel',
  imports: [TileFrameComponent, TextBoxComponent, BlenderCanvasComponent, BerryPickerComponent, BlendResultComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 min-w-0' },
  styleUrl: './blender-panel.component.css',
  template: `
    <celio-tile-frame heading="Berry Blender" [cancelable]="linked()" (cancel)="controller.stopLink()">
      @if (choosing() !== null) {
        <celio-berry-picker class="mt-2 mb-4 flex-1" [selected]="controller.berries()[choosing()!]"
                            (preview)="controller.preview.set($event)" (choose)="choose($event)"/>
      } @else {
        <div class="blender-area mt-2 mb-4">
          <div class="blender-screen">
            <celio-blender-canvas [stage]="controller.stage" label="Berry Blender"/>
          </div>
          @if (controller.result(); as result) {
            <celio-blend-result class="blender-over" [result]="result"/>
          }
        </div>
      }

      @if (!linked() && choosing() === null) {
        <div class="flex items-center justify-center pb-4">
          <button type="button" class="btn btn-lg px-10 text-2xl"
                  [disabled]="!controller.canStart()" (click)="controller.startLink()">Start
          </button>
        </div>
      }

      <celio-text-box class="mt-auto"
                      [text]="message()?.text"
                      [waiting]="message()?.waiting ?? false"
                      [arrow]="message()?.arrow ?? false"/>
    </celio-tile-frame>
  `,
})
export class BlenderPanelComponent {
  protected readonly controller = inject(BlenderController);
  protected readonly BlenderStep = BlenderStep;
  protected readonly BlenderPhase = BlenderPhase;

  protected readonly linked = computed(() => this.controller.step() === BlenderStep.Linked);
  protected readonly choosing = this.controller.choosing;
  protected readonly blending = computed(() => this.controller.phase() === BlenderPhase.Blending);

  protected readonly message = computed<TextBoxMessage | undefined>(() => {
    const choosing = this.choosing();
    if (choosing !== null) return { text: `Please choose a BERRY for ${TRAINERS[choosing].name}.`, arrow: true };
    if (this.controller.unsupportedDevice()) {
      return { text: 'The games on the Switch have no BERRY BLENDER. Disconnect it to choose another device.' };
    }
    switch (this.controller.step()) {
      case BlenderStep.Connect:
        return { text: 'Waiting for a device to connect to the browser', waiting: true };
      case BlenderStep.Ready:
        return this.controller.canStart()
          ? { text: 'Press START when you are ready.', arrow: true }
          : { text: 'Add the BERRY(s) you want to blend.', arrow: true };
      case BlenderStep.Linked:
        return this.linkedMessage();
      case BlenderStep.Ending:
        return { text: 'Blending finished', waiting: true };
    }
  });

  private linkedMessage(): TextBoxMessage | undefined {
    switch (this.controller.phase()) {
      case BlenderPhase.Linkup:
        return { text: 'Linking', waiting: true };
      case BlenderPhase.ChooseBerry:
        return { text: 'Choose a BERRY in your game you want to blend.', waiting: true };
      case BlenderPhase.AwaitBerries:
        return { text: 'Blending', waiting: true };
      case BlenderPhase.Intro:
        return;
      case BlenderPhase.AwaitStart:
        return;
      case BlenderPhase.Blending:
        return;
      case BlenderPhase.Results:
        return { text: 'Would you like to blend another BERRY?' };
      case BlenderPhase.Saving:
        return;
      default: {
        const notice = this.controller.notice();
        return { text: `${notice ?? 'Link mode is ready.'} Press A at the blender to start${notice ? ' again' : ''}.` };
      }
    }
  }

  protected choose(berry: Berry): void {
    this.controller.chooseBerry(this.choosing()!, berry);
    this.choosing.set(null);
  }
}
