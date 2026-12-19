import {ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, output, signal} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DeviceWizard, WizardMessage } from '../deviceWizard.abstract';
import { StatusEmitterAbstract } from '../../../../../shared/linkExchange/statusEmitter/statusEmitter.abstract';
import {ConnectionMode, ConnectResult, LinkDeviceService} from '../../../../../services/linkdevice.service';
import {LinkDeviceConnection} from '../../../../../services/linkDevice/linkDeviceConnection';
import {StatusEmitterLinkDevice} from '../../../../../shared/linkExchange/statusEmitter/statusEmitter.linkDevice';
import {firmwareAtLeast, LinkDeviceUtils, MIN_FIRMWARE} from '../../../../../shared/linkDeviceUtils';
import {ToastService, ToastType} from '../../../../../services/toast.service';


@Component({
  selector: 'celio-gba-wizard',
  templateUrl: './gbaWizard.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 flex-col' },
})

export class GbaWizardComponent implements DeviceWizard, OnInit {
  /** Whose GB-Link this is, 0 for Player 1. It stays connected when the page changes. */
  readonly player = input(0);

  readonly message = output<WizardMessage>();
  readonly ready = output<StatusEmitterAbstract>();
  readonly cancel = output<void>();
  readonly disconnected = output<void>();

  private linkDevices = inject(LinkDeviceService);
  private toastService = inject(ToastService);
  private destroyRef = inject(DestroyRef);

  /** The player's connected GB-Link, undefined while it has none. */
  private get connection(): LinkDeviceConnection | undefined {
    return this.linkDevices.getConnection(this.player());
  }

  protected readonly connected = signal(false);

  protected readonly usbSupported: boolean =
    typeof navigator !== 'undefined' && navigator.usb !== undefined;
  protected readonly serialSupported: boolean =
    typeof navigator !== 'undefined' && navigator.serial !== undefined;

  ngOnInit(): void {
    // In ngOnInit: the player input isn't set yet in the constructor
    const connection = this.connection;
    if (connection) {
      this.watchUnplug(connection);
      this.onConnected(connection);
      this.message.emit({ text: 'Connected!' });
    }
    else {
      this.message.emit({ text: 'Plug in your GBLink and click connect.', arrow: true });
    }
  }

  protected disconnect(): void {
    this.disconnected.emit();
  }

  private watchUnplug(connection: LinkDeviceConnection): void {
    connection.disconnectEvents$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.disconnected.emit());
  }

  private onConnected(connection: LinkDeviceConnection): void {
    this.connected.set(true);
    let statusEmitter = new StatusEmitterLinkDevice(connection);
    LinkDeviceUtils.tryEnableLinkMode(statusEmitter)
      .then(() => {
        this.ready.emit(statusEmitter);
      })
      .catch(error => {
        this.toastService.show(error, ToastType.Error, 4000)
        console.error(error);
        LinkDeviceUtils.sendCancel(statusEmitter).then(() => {
          this.disconnected.emit();
        })
      })
  }

  private connectTransport(): ConnectionMode | null {
    return this.usbSupported ? ConnectionMode.Usb : (this.serialSupported ? ConnectionMode.Serial : null);
  }

  connect(): void {
    const kind = this.connectTransport();
    if (kind === null) return;

    //this.firmwareError = null;
    this.linkDevices.connect(this.player(), kind)
      .then(async result => {
          if (result === ConnectResult.InUse) {
            this.toastService.show('This GB-Link is already in use on this page', ToastType.Error, 4000);
            return;
          }
          const connection = this.connection;
          if (result !== ConnectResult.Connected || !connection) return;
          this.watchUnplug(connection);

          const version = await LinkDeviceUtils.getFirmwareVersion(connection)
            ?? await LinkDeviceUtils.getFirmwareVersion(connection);

          if (version && firmwareAtLeast(version, MIN_FIRMWARE)) {
            this.message.emit({ text: 'Connected!' });
            this.onConnected(connection);
            return;
          }

          const min = `v${MIN_FIRMWARE.major}.${MIN_FIRMWARE.minor}.${MIN_FIRMWARE.patch}`;
          const have = version ? `firmware v${version.major}.${version.minor}.${version.patch}` : 'an older firmware';
          //this.firmwareError = `This adapter runs ${have}. Update it to ${min} or newer, then connect again.`;
          await connection.disconnect();
        }
      )
  }
}
