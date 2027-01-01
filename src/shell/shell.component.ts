import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { NgOptimizedImage, NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter } from 'rxjs';
import { ThemeService } from '../services/theme.service';
import { FROM_LAUNCHER, LAUNCHER_URL } from '../shared/launcher';

interface ModeLink {
  path: string;
  label: string;
  hint: string;
}

// Main layout of the new frontend: horizontal mode menu on top, the active mode below.
@Component({
  selector: 'celio-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, NgOptimizedImage, NgTemplateOutlet],
  templateUrl: './shell.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown.escape)': 'menuOpen.set(false)' },
})
export class ShellComponent {
  protected readonly theme = inject(ThemeService);

  protected readonly modes: ModeLink[] = [
    { path: 'online', label: 'Online', hint: 'Link with other players over the internet' },
    { path: 'local', label: 'Local', hint: 'Link devices and emulators on this computer' },
    { path: 'simulator', label: 'File Trading', hint: 'Trade with a simulated partner using .pk3 / .ek3 files' },
    { path: 'blender', label: 'Berry Blending', hint: 'Blend Pokéblocks with simulated players' },
  ];

  protected readonly fromLauncher = FROM_LAUNCHER;
  protected readonly launcherUrl = LAUNCHER_URL;

  // The sidebar with the modes and the external links on small screens
  protected readonly menuOpen = signal(false);

  constructor() {
    inject(Router).events.pipe(
      filter((e): e is NavigationEnd => e instanceof NavigationEnd),
      takeUntilDestroyed(inject(DestroyRef)),
    ).subscribe(() => this.menuOpen.set(false));
  }
}
