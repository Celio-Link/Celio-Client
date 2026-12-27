import {afterNextRender, Directive, ElementRef, inject} from '@angular/core';

/**
 * The keyboard for a pick list of `.pick-item` buttons, like a menu in the games. The cursor is the focused item:
 * Up and Down move it (round from the last item to the first), Home and End go to the first and the last, and
 * Enter or Space pick it, as a focused button does. Hovering an item moves the cursor there too, so the mouse and
 * the keys never point at different items. Items hidden with CSS are skipped.
 *
 * The list takes the focus when it appears, unless something else on the page has it: with several lists on a
 * page (the Local page's players) only the first one gets it.
 */
@Directive({
  selector: '[celioPickList]',
  host: {
    '(keydown)': 'onKeydown($event)',
    '(mouseover)': 'onMouseover($event)',
  },
})
export class PickListDirective {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    afterNextRender(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      this.cursorItem(this.items())?.focus({ preventScroll: true });
    });
  }

  protected onKeydown(event: KeyboardEvent): void {
    const items = this.items();
    if (!items.length) return;
    const focused = items.indexOf(document.activeElement as HTMLButtonElement);
    const at = focused >= 0 ? focused : Math.max(0, items.indexOf(this.cursorItem(items)!));
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = (at + 1) % items.length; break;
      case 'ArrowUp': next = (at - 1 + items.length) % items.length; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      default: return;
    }
    event.preventDefault();
    items[next].focus();
  }

  protected onMouseover(event: MouseEvent): void {
    const item = (event.target as HTMLElement).closest<HTMLButtonElement>('.pick-item');
    if (item && this.items().includes(item) && document.activeElement !== item) item.focus({ preventScroll: true });
  }

  private items(): HTMLButtonElement[] {
    return Array.from(this.host.nativeElement.querySelectorAll<HTMLButtonElement>('.pick-item'))
      .filter(item => item.offsetParent !== null && !item.disabled);
  }

  // The item the list shows the cursor on, the first when none
  private cursorItem(items: HTMLButtonElement[]): HTMLButtonElement | undefined {
    return items.find(item => item.classList.contains('is-cursor')) ?? items[0];
  }
}
