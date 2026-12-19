import {CancelCommand, CommandType, GetFirmwareInfoCommand, LinkStatus, FirmwareVersion, LinkMode, SetModeCommand} from './linkExchange/common';
import {StatusEmitterAbstract} from './linkExchange/statusEmitter/statusEmitter.abstract';
import {LinkDeviceConnection} from '../services/linkDevice/linkDeviceConnection';
import {catchError, filter, firstValueFrom, map, of, Subscription, take, timeout} from 'rxjs';

/** The oldest firmware the client links with: older ones speak another link protocol. */
export const MIN_FIRMWARE: FirmwareVersion = { major: 3, minor: 0, patch: 0 };

export function firmwareAtLeast(version: FirmwareVersion, min: FirmwareVersion): boolean {
  if (version.major !== min.major) return version.major > min.major;
  if (version.minor !== min.minor) return version.minor > min.minor;
  return version.patch >= min.patch;
}

export class LinkDeviceUtils {
  static sendCancel(statusEmitter: StatusEmitterAbstract):Promise<void> {
    return new Promise<void>((resolve, reject) => {
      statusEmitter.receiveCommand(new CancelCommand()).then(ok => {
        if (!ok) {
          reject(new Error('Failed to send Cancel command'));
        }
        resolve();
      });
    });
  }

  private static enableLinkMode(statusEmitter: StatusEmitterAbstract, mode: LinkMode = LinkMode.onlineLink, variant?: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      statusEmitter.receiveCommand(new SetModeCommand(mode, variant)).then(ok => {
        if (!ok) {
          reject(new Error('Failed to send SetMode command'));
        }
        resolve();
      })
    })
  }

  private static createReadyPromise(statusEmitter: StatusEmitterAbstract, timeoutMs = 2500): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let subscription: Subscription | undefined;
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Timed out waiting for device to get ready'));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        subscription?.unsubscribe();
      };

      // A device replays its earlier statuses right away when subscribed to, e.g. the DeviceReady of the last time
      // link mode was enabled: only one from now on answers this SetMode
      let past = true;
      subscription = statusEmitter.status$().subscribe(status => {
        if (past) return;
        console.log("Status: " + LinkStatus[status]);
        if (status === LinkStatus.DeviceReady) {
          cleanup();
          resolve();
        }
      });
      past = false;
    });
  }

  static async tryEnableLinkMode(statusEmitter: StatusEmitterAbstract, mode: LinkMode = LinkMode.onlineLink, variant?: number) {
    const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const waitForReady = this.createReadyPromise(statusEmitter);

    await this.sendCancel(statusEmitter);
    await delay(500);
    await this.enableLinkMode(statusEmitter, mode, variant);
    await waitForReady;
  }

  // Query the firmware version (GetFirmwareInfo, 0x0F). The reply arrives on
  // the data channel, so subscribe before sending. Resolves undefined on
  // timeout — firmware too old to answer, or no device.
  static async getFirmwareVersion(linkDevice: LinkDeviceConnection, timeoutMs: number = 1500): Promise<FirmwareVersion | undefined> {
    const responsePromise = firstValueFrom(
      linkDevice.dataRawEvents$.pipe(
        filter(bytes =>
          bytes.length >= 4 &&
          bytes[0] === CommandType.GetFirmwareInfo
        ),
        map(bytes => ({
          major: bytes[1],
          minor: bytes[2],
          patch: bytes[3],
        })),
        take(1),
        timeout(timeoutMs),
        catchError(() => of(undefined))
      )
    );

    const sent = await linkDevice.sendCommand(new GetFirmwareInfoCommand());
    return sent ? responsePromise : undefined;
  }
}


