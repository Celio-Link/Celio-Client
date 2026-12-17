import { Injectable, signal } from '@angular/core';

const THEME_KEY = 'celio-theme';
const THEME_LIGHT = 'emerald';
const THEME_DARK = 'emerald-dark';

// The initial theme is applied by the inline script in index.html before Angular boots,
// so this service only reads it back and handles switching.
@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly isDark = signal(document.documentElement.getAttribute('data-theme') === THEME_DARK);

  toggle(): void {
    const dark = !this.isDark();
    this.isDark.set(dark);
    const theme = dark ? THEME_DARK : THEME_LIGHT;
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
    }
  }
}
