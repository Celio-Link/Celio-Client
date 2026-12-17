import { Routes } from '@angular/router';
import { LayoutComponent } from '../layout/layout.component';
import { OnlineLinkComponent } from '../pages/onlineLink/onlineLink.component';
import { TradeEmuComponent } from '../pages/tradeEmu/tradeEmu.component';
import { EmulatorLinkComponent } from '../pages/emulatorLink/emulatorLink.component';
import {EmulatorOnlineLinkComponent} from '../pages/emulatorOnlineLink/emulatorOnlineLink.component';
import { LinkMode } from '../shared/linkExchange/common';
import {AwOnlineLinkComponent} from '../pages/awOnlineLink/awOnlineLink.component';

export const routes: Routes = [
  // New frontend, built next to the current one
  { path: 'next', loadChildren: () => import('../next/next.routes').then(m => m.NEXT_ROUTES) },
  {
    path: '',
    component: LayoutComponent, // persistent sidebar
    children: [
      { path: '', redirectTo: 'onlineLink', pathMatch: 'full' },
      { path: 'onlineLink', component: OnlineLinkComponent },
      { path: 'tradeEmu', component: TradeEmuComponent },
      { path: 'emulatorLink', component: EmulatorLinkComponent },
      { path: 'emulatorOnlineLink', component: EmulatorOnlineLinkComponent },
      { path: 'advanceWarsLink', component: AwOnlineLinkComponent },
    ]
  }
];
