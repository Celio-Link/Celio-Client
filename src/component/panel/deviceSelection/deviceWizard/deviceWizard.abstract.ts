import { OutputRef } from "@angular/core";
import {StatusEmitter} from '../../../../shared/linkExchange/statusEmitter/statusEmitter';
import {TextBoxMessage} from '../../../textBox/textBox.component';

export abstract class AbstractDeviceWizard {
  abstract readonly message: OutputRef<TextBoxMessage>;
  abstract readonly deviceReady: OutputRef<StatusEmitter>;
  abstract readonly cancel: OutputRef<void>;
  abstract readonly disconnected: OutputRef<void>;

  abstract renewSession(): void;
}
