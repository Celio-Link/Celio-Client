import { LinkDeviceBase } from './linkDeviceConnection';
import {
  Command,
  CommandType,
  DATA_ARRAY_LENGTH,
  DataArray,
  LinkStatus,
  PlayerSettingsCommand,
} from '../../shared/linkExchange/common';
import { DeviceType } from '../linkdevice.service';
import { BlenderPartner } from '../../shared/blender/blenderPartner';
import { Berry } from '../../shared/blender/berries';
import { GAME_SEAT } from '../../shared/blender/blenderPlayer';
import { CMD_WORDS, LinkTrainer } from '../../shared/gameLink';

/** A seat's command in a data packet: the seat, then the 8 words little-endian. */
const SEAT_BLOCK_SIZE = 1 + CMD_WORDS * 2;
const PACKET_COMMANDS = DATA_ARRAY_LENGTH / SEAT_BLOCK_SIZE;

enum LinkState {
  Idle = 'idle',
  AwaitPlayerSettings = 'awaitPlayerSettings',
  /** As if its game had opened the link and waited for seat 0's. */
  Open = 'open',
  Linked = 'linked',
}

/**
 * A simulated player of the Berry Blender as a link device. To a link session it is a GB-Link in
 * the GBA online mode, with a game on it that joins every link-up at once; what that game answers is
 * up to its BlenderPartner.
 */
export class BlenderLinkDevice extends LinkDeviceBase {
  readonly partner: BlenderPartner;
  private state = LinkState.Idle;

  constructor(trainer: LinkTrainer, berry: Berry) {
    super();
    const link = {
      send: (commands: number[][]) => this.emitCommands(commands),
      closed: () => this.reopen(),
    };
    this.partner = new BlenderPartner(link, trainer, berry);
  }

  override type(): DeviceType {
    return DeviceType.Simulated;
  }

  sendCommand(command: Command): Promise<boolean> {
    switch (command.type) {
      case CommandType.Cancel:
        this.stop();
        break;
      case CommandType.SetMode:
        this.stop();
        this.state = LinkState.AwaitPlayerSettings;
        this.statusSubject.next(LinkStatus.DeviceReady);
        this.statusSubject.next(LinkStatus.AwaitPlayerSettings);
        break;
      case CommandType.PlayerSettings:
        if (this.state !== LinkState.AwaitPlayerSettings) break;
        this.state = LinkState.Open;
        this.partner.seat = (command as PlayerSettingsCommand).playerIndex;
        this.statusSubject.next(LinkStatus.HandshakeReceived);
        break;
      case CommandType.StartHandshake:
        // Every game is ready, so the real one has opened its link
        if (this.state === LinkState.Open) this.partner.linkOpening();
        break;
      case CommandType.ConnectLink:
        if (this.state !== LinkState.Open && this.state !== LinkState.Linked) break;
        this.state = LinkState.Linked;
        this.partner.linkOpened();
        // Only ever in answer to ConnectLink: the session counts these
        this.statusSubject.next(LinkStatus.LinkConnected);
        break;
    }
    return Promise.resolve(true);
  }

  /**
   * A data packet: up to three commands, zeros for a frame without one. Only the game's count, the other
   * simulated players' come here too.
   */
  sendData(data: DataArray): Promise<boolean> {
    const commands: number[][] = [];
    for (let at = 0; at < DATA_ARRAY_LENGTH; at += SEAT_BLOCK_SIZE) {
      if (data[at] !== GAME_SEAT) continue;
      const words = Array.from(
        { length: CMD_WORDS },
        (_, i) => data[at + 1 + i * 2] | (data[at + 2 + i * 2] << 8),
      );
      if (words[0] !== 0) commands.push(words);
    }
    this.partner.receive(commands);
    return Promise.resolve(true);
  }

  // The simulated player takes no raw data
  sendDataRaw(_data: Uint8Array): Promise<boolean> {
    return Promise.resolve(false);
  }

  disconnect(): Promise<void> {
    this.stop();
    this.disconnectSubject.next();
    return Promise.resolve();
  }

  /** The game's device left the link without the games closing it. */
  gameLeft(): void {
    this.partner.linkClosed();
    this.reopen();
  }

  // As the adapter does after its game closed the link, so the games can link up again
  private reopen(): void {
    if (this.state !== LinkState.Linked) return;
    this.state = LinkState.Open;
    this.statusSubject.next(LinkStatus.LinkReconnecting);
    this.statusSubject.next(LinkStatus.HandshakeReceived);
  }

  private stop(): void {
    if (this.state === LinkState.Idle) return;
    this.state = LinkState.Idle;
    this.partner.linkClosed();
    this.statusSubject.next(LinkStatus.LinkClosed);
  }

  // The game's adapter plays one command a frame, also an empty one. It skips blocks of its own seat,
  // so those fill the packet.
  private emitCommands(commands: number[][]): void {
    for (let first = 0; first < commands.length; first += PACKET_COMMANDS) {
      const data = new Array<number>(DATA_ARRAY_LENGTH).fill(0);
      for (let i = 0; i < PACKET_COMMANDS; i++) {
        const at = i * SEAT_BLOCK_SIZE;
        const words = commands[first + i];
        data[at] = words ? this.partner.seat : GAME_SEAT;
        words?.forEach((word, w) => {
          data[at + 1 + w * 2] = word & 0xff;
          data[at + 2 + w * 2] = word >> 8;
        });
      }
      this.dataSubject.next(data as DataArray);
    }
  }
}
