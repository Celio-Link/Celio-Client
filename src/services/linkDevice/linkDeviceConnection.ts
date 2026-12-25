import { Observable, Subject } from 'rxjs';
import { Command, DATA_ARRAY_LENGTH, DataArray, LinkStatus } from '../../shared/linkExchange/common';
import {DeviceType} from '../linkdevice.service';


export interface LinkDeviceConnection {
  readonly statusEvents$: Observable<LinkStatus>;
  readonly dataEvents$: Observable<DataArray>;
  readonly dataRawEvents$: Observable<Uint8Array>;
  readonly disconnectEvents$: Observable<void>;

  sendData(data: DataArray): Promise<boolean>;
  sendDataRaw(data: Uint8Array): Promise<boolean>;
  sendCommand(command: Command): Promise<boolean>;
  disconnect(): Promise<void>;
  type(): DeviceType;
}

/** The events both transports share. */
export abstract class LinkDeviceBase implements LinkDeviceConnection {

  protected readonly statusSubject = new Subject<LinkStatus>();
  readonly statusEvents$ = this.statusSubject.asObservable();

  protected readonly dataSubject = new Subject<DataArray>();
  readonly dataEvents$ = this.dataSubject.asObservable();

  protected readonly dataRawSubject = new Subject<Uint8Array>();
  readonly dataRawEvents$ = this.dataRawSubject.asObservable();

  protected readonly disconnectSubject = new Subject<void>();
  readonly disconnectEvents$ = this.disconnectSubject.asObservable();

  /** A data-channel payload: a link packet, or a command reply (GetFirmwareInfo: [0x0F, major, minor, patch, flags]). */
  protected emitData(bytes: Uint8Array): void {
    if (bytes.byteLength === DATA_ARRAY_LENGTH) this.dataSubject.next(Array.from(bytes) as DataArray);
    else if (bytes.byteLength > 0) this.dataRawSubject.next(bytes);
  }

  abstract sendData(data: DataArray): Promise<boolean>;
  abstract sendDataRaw(data: Uint8Array): Promise<boolean>;
  abstract sendCommand(command: Command): Promise<boolean>;
  abstract disconnect(): Promise<void>;
  abstract type(): DeviceType;
}
