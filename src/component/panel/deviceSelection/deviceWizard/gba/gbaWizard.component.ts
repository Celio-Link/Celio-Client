import {ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, output, signal} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractDeviceWizard } from '../deviceWizard.abstract';
import {ConnectResult, DeviceType, LinkDeviceService} from '../../../../../services/linkdevice.service';
import {LinkDeviceConnection} from '../../../../../services/linkDevice/linkDeviceConnection';
import {StatusEmitter} from '../../../../../shared/linkExchange/statusEmitter/statusEmitter';
import { LinkDeviceUtils } from '../../../../../shared/linkDeviceUtils';
import {ToastService, ToastType} from '../../../../../services/toast.service';
import {TextBoxMessage} from '../../../../textBox/textBox.component';


@Component({
  selector: 'celio-gba-wizard',
  templateUrl: './gbaWizard.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 flex-col' },
})

export class GbaWizardComponent implements AbstractDeviceWizard, OnInit {

  readonly player = input(0);

  readonly message = output<TextBoxMessage>();
  readonly deviceReady = output<StatusEmitter>();
  readonly cancel = output<void>();
  readonly disconnected = output<void>();

  private linkDeviceService = inject(LinkDeviceService);
  private toastService = inject(ToastService);
  private destroyRef = inject(DestroyRef);

  private get connection(): LinkDeviceConnection | undefined {
    return this.linkDeviceService.getConnection(this.player());
  }

  protected readonly connected = signal(false);

  ngOnInit(): void {

    const connection = this.connection;
    if (connection) {
      this.onConnected(connection);
      this.message.emit({text: 'Connected!'});
    } else {
      this.message.emit({text: 'Plug in your GBLink and click connect.', arrow: true});
    }
  }

  protected disconnect(): void {
    this.connection?.disconnect();
  }

  private onConnected(connection: LinkDeviceConnection): void {
    this.connected.set(true);
    connection.disconnectEvents$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.disconnected.emit());
    this.renewSession();
  }

  connect(): void {
    this.linkDeviceService.connect(this.player(), DeviceType.Gba)
      .then(async result => {
          if (result === ConnectResult.InUse) {
            this.toastService.show('This GB-Link is already in use on this page', ToastType.Error, 4000);
            return;
          }
          this.onConnected(this.connection!);
        }
      ).catch(error => {
        this.toastService.show(error.message, ToastType.Error, 4000);}
    )
  }

  renewSession(): void {

    let statusEmitter = new StatusEmitter(this.connection!);

    LinkDeviceUtils.tryEnableLinkMode(statusEmitter)
      .then(() => {
        this.deviceReady.emit(statusEmitter);
        this.message.emit({ text: 'Connected!' });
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
