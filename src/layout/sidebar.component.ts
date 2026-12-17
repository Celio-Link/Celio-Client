import { Component } from '@angular/core';
import { RouterLink, RouterLinkActive } from '@angular/router';
import { FROM_LAUNCHER, LAUNCHER_URL } from '../shared/launcher';

@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  templateUrl: './sidebar.component.html'
})
export class SidebarComponent {
  // When this client was opened from the GB Link launcher (?from=gblink-launcher),
  // show a "Return to Launcher" sidebar item so users can hop back to it.
  protected readonly launcherUrl = LAUNCHER_URL;
  protected readonly fromLauncher = FROM_LAUNCHER;
}
