import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output, signal } from '@angular/core';
import { NgClass } from '@angular/common';
import { DeviceKind } from '../../../models/device';
import { StatusEmitterAbstract } from '../../../shared/linkExchange/statusEmitter/statusEmitter.abstract';
import { GbaWizardComponent } from './deviceWizard/gba/gbaWizard.component';
import { WizardMessage } from './deviceWizard/deviceWizard.abstract';
import { MgbaWizardComponent } from './deviceWizard/mGBA/mgbaWizard.component';
import { BrowserWizardComponent } from './deviceWizard/inbrowserEmu/browserWizard.component';
import { TextBoxComponent } from '../../textBox/textBox.component';

const DEFAULT_MESSAGE: WizardMessage = { text: 'How do you want to connect?', waiting: false, arrow: true};

interface DeviceOption {
  kind: DeviceKind;
  label: string;
  desktopOnly?: boolean;
}

@Component({
  selector: 'celio-device-selection',
  imports: [NgClass, GbaWizardComponent, MgbaWizardComponent, BrowserWizardComponent, TextBoxComponent],
  templateUrl: './deviceSelection.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'flex flex-1 flex-col' },
})
export class DeviceSelectionComponent {

  /** Whose device this is: this player's GB-Link or emulator. 0 for Player 1. */
  protected readonly DeviceKind = DeviceKind;

  readonly player = input(0);

  readonly allowed = input<readonly DeviceKind[]>([DeviceKind.Gba, DeviceKind.Mgba, DeviceKind.Browser, DeviceKind.Switch]);
  readonly selected = input<DeviceKind | null>(null);

  readonly deviceSelected = output<DeviceKind>();

  readonly deviceReady = output<StatusEmitterAbstract>();

  // The device was disconnected, by the wizard's Disconnect button or by unplugging it
  readonly deviceDisconnect = output<void>();

  protected readonly activeDevice = signal<DeviceKind | null>(null);

  protected readonly message = signal(DEFAULT_MESSAGE);

  private readonly options: DeviceOption[] = [
    { kind: DeviceKind.Gba, label: 'Gameboy Advance' },
    { kind: DeviceKind.Switch, label: 'Nintendo Switch' },
    { kind: DeviceKind.Mgba, label: 'mGBA', desktopOnly: true },
    { kind: DeviceKind.Browser, label: 'Browser' },
  ];

  protected readonly visibleOptions = computed(() =>
    this.options.filter((option) => this.allowed().includes(option.kind)),
  );

  protected readonly cursor = linkedSignal<DeviceKind | null>(
    () => this.selected() ?? this.visibleOptions()[0]?.kind ?? null,
  );

  protected choose(kind: DeviceKind): void {
    this.deviceSelected.emit(kind);
    this.activeDevice.set(kind);
  }

  protected disconnect(): void {
    this.back();
    this.deviceDisconnect.emit();
  }

  protected back(): void {
    this.activeDevice.set(null);
    this.message.set(DEFAULT_MESSAGE);
  }
}
