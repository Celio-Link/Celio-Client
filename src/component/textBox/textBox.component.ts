import {
  afterEveryRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  signal,
} from '@angular/core';

const REDUCED_MOTION =
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Bordered game text box. Types its text out char by char, like the dialog boxes in the games.
 * Typing starts again when the text changes or the box is shown again (e.g. its step becomes active).
 * Always two lines high; text that doesn't fit ends in an ellipsis.
 *
 * Usage: <celio-text-box class="mt-auto" [text]="message()" [waiting]="true" [arrow]="true" />
 */
@Component({
  selector: 'celio-text-box',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    // 2 lines + 2×10px border (box-fine) + 2×10px padding
    class: 'box box-fine relative block h-[calc(2lh+40px)] font-Gen3 text-2xl',
    '[class.waiting]': 'waiting()',
  },
  template: `
    <!-- The untyped rest is already laid out (transparent), so words don't jump to the next line while typing -->
    <!-- With the arrow, the text keeps clear of the lower right corner -->
    <p class="line-clamp-2" [class.pr-4]="arrow()" aria-hidden="true">{{ typed() }}<span class="text-transparent">{{ untyped() }}</span>@if (waiting() && done()) {<span class="dots"></span>}</p>
    <span class="sr-only" aria-live="polite">{{ text() }}</span>
    @if (arrow() && done()) {
      <!-- Bobbing arrow in the lower right corner, like the game's "continue" marker -->
      <img src="assets/down_arrow.png" alt="" class="animate-bob image-pixelated pointer-events-none absolute right-2 bottom-3 h-3.5 w-3.5" />
    }
  `,
})
export class TextBoxComponent {
  readonly text = input.required<string>();
  // Animated dots after the text, once it is typed out
  readonly waiting = input(false);
  // Bobbing arrow in the lower right corner, once the text is typed out
  readonly arrow = input(false);
  readonly msPerChar = input(30);

  private readonly count = signal(0);
  // Bumped when the box is put on the page again, to type the text once more
  private readonly shown = signal(0);

  protected readonly typed = computed(() => this.text().slice(0, this.count()));
  protected readonly untyped = computed(() => this.text().slice(this.count()));
  protected readonly done = computed(() => this.count() >= this.text().length);

  constructor() {
    effect((onCleanup) => {
      const length = this.text().length;
      const msPerChar = this.msPerChar();
      this.shown();

      if (REDUCED_MOTION) {
        this.count.set(length);
        return;
      }
      this.count.set(0);
      const timer = setInterval(() => {
        this.count.update((count) => count + 1);
        if (this.count() >= length) clearInterval(timer);
      }, msPerChar);
      onCleanup(() => clearInterval(timer));
    });

    // Projected content (e.g. in a step) is created before it is shown, so restart typing
    // whenever the box is attached to the page again
    const host: HTMLElement = inject(ElementRef).nativeElement;
    let wasConnected = false;
    afterEveryRender(() => {
      if (host.isConnected && !wasConnected) this.shown.update((n) => n + 1);
      wasConnected = host.isConnected;
    });
  }
}
