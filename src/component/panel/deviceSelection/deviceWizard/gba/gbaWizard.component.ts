import {ChangeDetectionStrategy, Component, inject, OnInit, output, signal} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DeviceWizard, WizardMessage } from '../deviceWizard.abstract';
import { StatusEmitterAbstract } from '../../../../../shared/linkExchange/statusEmitter/statusEmitter.abstract';
import {LinkDeviceService} from '../../../../../services/linkdevice.service';
import {StatusEmitterLinkDevice} from '../../../../../shared/linkExchange/statusEmitter/statusEmitter.linkDevice';
import {firmwareAtLeast, LinkDeviceUtils, MIN_FIRMWARE} from '../../../../../shared/linkDeviceUtils';
import {ToastService} from '../../../../../services/toast.service';


@Component({
  selector: 'celio-gba-wizard',
  templateUrl: './gbaWizard.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 flex-col' },
})

export class GbaWizardComponent implements DeviceWizard, OnInit {
  readonly message = output<WizardMessage>();
  readonly ready = output<StatusEmitterAbstract>();
  readonly cancel = output<void>();
  readonly disconnected = output<void>();

  private linkDeviceService = inject(LinkDeviceService);
  private toastService = inject(ToastService);

  protected readonly connected = signal(false);

  protected readonly usbSupported: boolean =
    typeof navigator !== 'undefined' && navigator.usb !== undefined;
  protected readonly serialSupported: boolean =
    typeof navigator !== 'undefined' && navigator.serial !== undefined;

  constructor() {
    this.linkDeviceService.disconnectEvents$
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.disconnected.emit());
  }

  ngOnInit(): void {
    if (this.linkDeviceService.isConnected()) {
      this.onConnected();
      this.message.emit({ text: 'Connected!' });
    }
    else {
      this.message.emit({ text: 'Plug in your GBLink and click connect.', arrow: true });
    }
  }

  protected disconnect(): void {
    this.disconnected.emit();
  }

  private onConnected(): void {
    this.connected.set(true);
    let statusEmitter = new StatusEmitterLinkDevice(this.linkDeviceService);
    LinkDeviceUtils.tryEnableLinkMode(statusEmitter)
      .then(() => {
        this.ready.emit(statusEmitter);
      })
      .catch(error => {
        this.toastService.show(error, 'error', 4000)
        console.error(error);
        LinkDeviceUtils.sendCancel(statusEmitter).then(() => {
          this.disconnected.emit();
        })
      })
  }

  private connectTransport(): 'usb' | 'serial' | null {
    return this.usbSupported ? 'usb' : (this.serialSupported ? 'serial' : null);
  }

  connect(): void {
    const kind = this.connectTransport();
    if (!kind) return;

    //this.firmwareError = null;
    this.linkDeviceService.connectDevice(kind)
      .then(async isConnected => {
          if (!isConnected) return;

          const version = await LinkDeviceUtils.getFirmwareVersion(this.linkDeviceService)
            ?? await LinkDeviceUtils.getFirmwareVersion(this.linkDeviceService);

          if (version && firmwareAtLeast(version, MIN_FIRMWARE)) {
            this.message.emit({ text: 'Connected!' });
            this.onConnected();
            return;
          }

          const min = `v${MIN_FIRMWARE.major}.${MIN_FIRMWARE.minor}.${MIN_FIRMWARE.patch}`;
          const have = version ? `firmware v${version.major}.${version.minor}.${version.patch}` : 'an older firmware';
          //this.firmwareError = `This adapter runs ${have}. Update it to ${min} or newer, then connect again.`;
          await this.linkDeviceService.disconnect();
        }
      )
  }
}
