import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  inject,
  input,
  linkedSignal,
  OnInit,
  output,
  signal, viewChild
} from '@angular/core';
import { NgClass } from '@angular/common';
import { Subscription } from 'rxjs';
import { GbaWizardComponent } from './deviceWizard/gba/gbaWizard.component';
import { AbstractDeviceWizard } from './deviceWizard/deviceWizard.abstract';
import { MgbaWizardComponent } from './deviceWizard/mGBA/mgbaWizard.component';
import { BrowserWizardComponent } from './deviceWizard/inbrowserEmu/browserWizard.component';
import { SwitchWizardComponent } from './deviceWizard/switch/switchWizard.component';
import { TextBoxComponent, TextBoxMessage } from '../../textBox/textBox.component';
import { TileFrameComponent } from '../../../layout/tile-frame.component';
import { PickListDirective } from '../../pickList/pickList.directive';
import {DeviceType, LinkDeviceService} from '../../../services/linkdevice.service';
import {StatusEmitter} from '../../../shared/linkExchange/statusEmitter/statusEmitter';

const DEFAULT_MESSAGE: TextBoxMessage = { text: 'How do you want to connect?', waiting: false, arrow: true};

interface DeviceOption {
  type: DeviceType;
  label: string;
  desktopOnly?: boolean;
}

@Component({
  selector: 'celio-device-selection',
  imports: [NgClass, GbaWizardComponent, MgbaWizardComponent, BrowserWizardComponent, SwitchWizardComponent, TextBoxComponent, TileFrameComponent, PickListDirective],
  templateUrl: './deviceSelection.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 min-w-0' },
})
export class DeviceSelectionComponent implements OnInit{

  private linkDeviceService = inject(LinkDeviceService);

  protected readonly DeviceKind = DeviceType;

  readonly player = input(0);
  /** The panel's heading; the Local page names its players' panels. */
  readonly heading = input('Device Connection');
  /** Grays the panel out, e.g. a seat that can't be connected yet. */
  readonly inactive = input(false);

  readonly allowed = input<readonly DeviceType[]>([DeviceType.Gba, DeviceType.Mgba, DeviceType.Browser, DeviceType.Switch]);
  readonly selected = input<DeviceType | null>(null);

  readonly deviceSelected = output<DeviceType>();

  readonly emitStatusEmitter = output<StatusEmitter>();

  readonly deviceDisconnect = output<void>();

  protected readonly activeDevice = signal<DeviceType | null>(null);
  /** The wizard handed its device over: from then on Disconnect ends it, not Cancel. */
  protected readonly ready = signal(false);

  protected readonly message = signal(DEFAULT_MESSAGE);
  private readonly wizard = viewChild<AbstractDeviceWizard>('wizard');

  private messageSubscription?: Subscription;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopDeviceMessages());
  }

  ngOnInit(): void {
    let connection = this.linkDeviceService.getConnection(this.player())
    if (connection) {
      this.choose(connection.type())
    }
  }

  protected onDeviceReady(device: StatusEmitter): void {
    this.stopDeviceMessages();
    this.ready.set(true);
    this.messageSubscription = device.message$().subscribe((outMessage: TextBoxMessage) => this.message.set(outMessage));
    this.emitStatusEmitter.emit(device);
  }

  private stopDeviceMessages(): void {
    this.messageSubscription?.unsubscribe();
    this.messageSubscription = undefined;
  }
  private readonly options: DeviceOption[] = [
    { type: DeviceType.Gba, label: 'Gameboy Advance' },
    { type: DeviceType.Switch, label: 'Nintendo Switch' },
    { type: DeviceType.Mgba, label: 'mGBA', desktopOnly: true },
    { type: DeviceType.Browser, label: 'Browser' },
  ];

  protected readonly visibleOptions = computed(() =>
    this.options.filter((option) => this.allowed().includes(option.type)),
  );

  protected readonly cursor = linkedSignal<DeviceType | null>(
    () => this.selected() ?? this.visibleOptions()[0]?.type ?? null,
  );

  protected choose(kind: DeviceType): void {
    this.deviceSelected.emit(kind);
    this.activeDevice.set(kind);
  }

  protected disconnect(): void {
    this.cancel();
    this.deviceDisconnect.emit();
  }

  protected cancel(): void {
    this.stopDeviceMessages();
    this.ready.set(false);
    this.activeDevice.set(null);
    this.message.set(DEFAULT_MESSAGE);
  }

  renewSession(): void {
    this.wizard()?.renewSession();
  }
}
