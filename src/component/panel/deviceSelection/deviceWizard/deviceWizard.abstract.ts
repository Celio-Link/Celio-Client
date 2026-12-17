import { OutputRef } from "@angular/core";
import {StatusEmitterAbstract} from '../../../../shared/linkExchange/statusEmitter/statusEmitter.abstract';

// Text for the device selection's text box. `waiting` adds animated dots while the wizard waits for something,
// `arrow` the bobbing arrow in the corner. Both only show once the text is typed out.
export interface WizardMessage {
  text: string;
  waiting?: boolean;
  arrow?: boolean;
}

export interface DeviceWizard {
  message: OutputRef<WizardMessage>;
  ready: OutputRef<StatusEmitterAbstract>;
  cancel: OutputRef<void>;
  // The device was disconnected, by the wizard's Disconnect button or by unplugging it
  disconnected: OutputRef<void>;
}
