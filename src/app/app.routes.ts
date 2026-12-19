import { Routes } from '@angular/router';
import { ShellComponent } from '../shell/shell.component';
import { OnlinePageComponent } from '../pages/online/online-page.component';
import { LocalPageComponent } from '../pages/local/local-page.component';
import { SimulatorPageComponent } from '../pages/simulator/simulator-page.component';

export const routes: Routes = [
  {
    path: '',
    component: ShellComponent,
    children: [
      { path: '', redirectTo: 'online', pathMatch: 'full' },
      { path: 'online', component: OnlinePageComponent },
      { path: 'local', component: LocalPageComponent },
      { path: 'simulator', component: SimulatorPageComponent },
    ],
  },
];
