import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  OnDestroy,
  OnInit,
  output,
  signal
} from '@angular/core';
import { AbstractDeviceWizard } from '../deviceWizard.abstract';
import {ToastService, ToastType} from '../../../../services/toast.service';
import {LinkDeviceConnection} from '../../../../services/linkDevice/linkDeviceConnection';
import {ConnectResult, DeviceType, LinkDeviceService} from '../../../../services/linkdevice.service';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {StatusEmitter} from '../../../../shared/linkExchange/statusEmitter/statusEmitter';
import {LinkDeviceUtils} from '../../../../shared/linkDeviceUtils';
import {TextBoxMessage} from '../../../textBox/textBox.component';

const EMULATOR_RELEASES_URL = 'https://github.com/Exormeter/mGBA_celio_edition/releases/tag/3.0.1';
const SCRIPT_RELEASES_URL = 'https://github.com/Celio-Link/Celio-mGBA-Link/releases/tag/v0.4';

enum MgbaPhase {
  Setup,
  Waiting,
  Connected,
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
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
export class MgbaWizardComponent implements AbstractDeviceWizard, OnInit, OnDestroy {

  private destroyRef = inject(DestroyRef);
  readonly player = input(0);
  readonly message = output<TextBoxMessage>();
  readonly deviceReady = output<StatusEmitter>();
  readonly cancel = output<void>();
  readonly disconnected = output<void>();

  private linkDeviceService = inject(LinkDeviceService);
  private readonly toastService = inject(ToastService);

  protected readonly phase = signal<MgbaPhase>(MgbaPhase.Setup);
  protected readonly MgbaPhase = MgbaPhase;
  protected readonly emulatorReleasesUrl = EMULATOR_RELEASES_URL;
  protected readonly scriptReleasesUrl = SCRIPT_RELEASES_URL;

  private get connection(): LinkDeviceConnection | undefined {
    return this.linkDeviceService.getConnection(this.player());
  }

  private closing = false;

  ngOnInit(): void {
    const connection = this.connection;
    if (connection) {
      this.onConnected(connection);
      this.message.emit({ text: 'Connected!' });
      this.phase.set(MgbaPhase.Connected)
    }
    else {
      this.message.emit({ text: 'Load via Tools → Scripting... → File → Load script...', arrow: true });
    }
  }

  ngOnDestroy() {
    this.closing = true;
  }

  private onConnected(connection: LinkDeviceConnection): void {
    connection.disconnectEvents$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.disconnected.emit());
    this.renewSession();
  }

  private async tryConnecting(): Promise<boolean> {
    while (!this.closing) {
      try {
        const result = await this.linkDeviceService.connect(this.player(), DeviceType.Mgba);
        if (result === ConnectResult.InUse){
          this.toastService.show("Connection is in use", ToastType.Error, 4000)
          return false;
        }
        else return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message !== "Connection failed") {
          return false;
        }
        console.log("Waiting for server...")
        await sleep(1000);
      }
    }
    return false;
  }

  protected async waitForServer(): Promise<void> {
    this.phase.set(MgbaPhase.Waiting);
    this.message.emit({ text: 'Waiting for mGBA to start the server', waiting: true });

    if (await this.tryConnecting()) {
      this.onConnected(this.connection!)
    }
  }

  protected disconnect(): void {
    this.connection?.disconnect();
  }

  renewSession(): void {
    let statusEmitter = new StatusEmitter(this.connection!);
    LinkDeviceUtils.tryEnableLinkMode(statusEmitter)
      .then(() => {
        this.deviceReady.emit(statusEmitter);
        this.message.emit({ text: 'Connected!' });
        this.phase.set(MgbaPhase.Connected)
      })
      .catch(error => {
        this.toastService.show(error, ToastType.Error, 4000)
        console.error(error);
        LinkDeviceUtils.sendCancel(statusEmitter).then(() => {
          this.disconnected.emit();
        })
      })
  }
}
