import { ChangeDetectionStrategy, Component, DestroyRef, inject, OnInit, output, signal } from '@angular/core';
import { take } from 'rxjs';
import { DeviceWizard, WizardMessage } from '../deviceWizard.abstract';
import { StatusEmitterAbstract } from '../../../../../shared/linkExchange/statusEmitter/statusEmitter.abstract';
import { StatusEmitterWebsocket } from '../../../../../shared/linkExchange/statusEmitter/statusEmitter.websocket';
import { LinkDeviceUtils } from '../../../../../shared/linkDeviceUtils';
import { EmulatorSelectionService } from '../../../../../services/emulatorSelection.service';
import {ToastService, ToastType} from '../../../../../services/toast.service';

const SCRIPT_RELEASES_URL = 'https://github.com/Exormeter/mGBA_celio_edition/releases/';

// 'setup': load the script into mGBA, 'waiting': for the script's local server, 'connected': linked to it
enum MgbaPhase {
  Setup,
  Waiting,
  Connected,
}

/**
 * Connects the desktop mGBA as the linked device. Our script runs a local WebSocket server
 * inside mGBA, and the StatusEmitterWebsocket talks to it like to a Celio device.
 */
@Component({
  selector: 'celio-mgba-wizard',
  templateUrl: './mgbaWizard.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 flex-col' },
})
export class MgbaWizardComponent implements DeviceWizard, OnInit {
  readonly message = output<WizardMessage>();
  readonly ready = output<StatusEmitterAbstract>();
  readonly cancel = output<void>();
  readonly disconnected = output<void>();

  private readonly emulatorSelection = inject(EmulatorSelectionService);
  private readonly toastService = inject(ToastService);

  protected readonly phase = signal<MgbaPhase>(MgbaPhase.Setup);
  protected readonly MgbaPhase = MgbaPhase;
  protected readonly scriptReleasesUrl = SCRIPT_RELEASES_URL;

  private websocket: StatusEmitterWebsocket | undefined;
  // Set once the wizard closes the connection itself, so that doesn't count as mGBA going away
  private closing = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.closeWebsocket());
  }

  ngOnInit(): void {
    // The script was loaded before in this visit: wait for its server right away
    if (this.emulatorSelection.isSetupComplete()) {
      this.waitForServer();
    } else {
      this.message.emit({ text: 'Load via Tools → Scripting... → File → Load script...' });
    }
  }

  protected waitForServer(): void {
    this.phase.set(MgbaPhase.Waiting);
    this.message.emit({ text: 'Waiting for mGBA to start the server', waiting: true });

    this.closeWebsocket();
    this.closing = false;
    const websocket = (this.websocket = new StatusEmitterWebsocket());

    // mGBA or its script was closed
    websocket.close$()
      .pipe(take(1))
      .subscribe(() => {
        if (!this.closing) this.disconnected.emit();
      });

    // open() keeps retrying until the script's server is up
    websocket.open()
      .then(() => websocket.checkVersion())
      .then((passedCheck) => {
        if (this.closing) return;
        if (!passedCheck) {
          this.emulatorSelection.setSetupComplete(false);
          this.closeWebsocket();
          this.phase.set(MgbaPhase.Setup);
          this.message.emit({ text: 'Please load the newest script version.' });
          this.toastService.show('Please download the newest script version.', ToastType.Error, 3000);
          return;
        }
        this.emulatorSelection.setSetupComplete(true);
        this.phase.set(MgbaPhase.Connected);
        this.message.emit({ text: 'Connected!' });
        return LinkDeviceUtils.tryEnableLinkMode(websocket).then(() => {
          if (!this.closing) this.ready.emit(websocket);
        });
      })
      .catch((error) => {
        this.toastService.show(String(error), ToastType.Error, 4000);
        console.error(error);
      });
  }

  protected disconnect(): void {
    this.disconnected.emit();
  }

  private closeWebsocket(): void {
    this.closing = true;
    this.websocket?.destroy();
    this.websocket = undefined;
  }
}
