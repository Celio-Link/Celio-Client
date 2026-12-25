import { OutputRef } from "@angular/core";
import {StatusEmitter} from '../../../../shared/linkExchange/statusEmitter/statusEmitter';

// Text for the device selection's text box. `waiting` adds animated dots while the wizard waits for something,
// `arrow` the bobbing arrow in the corner. Both only show once the text is typed out.
export interface WizardMessage {
  text: string;
  waiting?: boolean;
  arrow?: boolean;
}

export abstract class AbstractDeviceWizard {
  abstract readonly message: OutputRef<WizardMessage>;
  abstract readonly deviceReady: OutputRef<StatusEmitter>;
  abstract readonly cancel: OutputRef<void>;
  abstract readonly disconnected: OutputRef<void>;

  abstract renewSession(): void;
}
