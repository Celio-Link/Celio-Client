import { OutputRef } from "@angular/core";
import {StatusEmitter} from '../../../../shared/linkExchange/statusEmitter/statusEmitter';

export interface WizardMessage {
  text: string;
  waiting?: boolean; // show dots
  arrow?: boolean; // show arrow
}

export abstract class AbstractDeviceWizard {
  abstract readonly message: OutputRef<WizardMessage>;
  abstract readonly deviceReady: OutputRef<StatusEmitter>;
  abstract readonly cancel: OutputRef<void>;
  abstract readonly disconnected: OutputRef<void>;

  abstract renewSession(): void;
}
