import { Observable, Subject } from 'rxjs';
import { Command, CommandType, DATA_ARRAY_LENGTH, DataArray, LinkMode, LinkStatus, PlayerSettingsCommand, SetModeCommand } from '../../shared/linkExchange/common';
import { LinkDeviceBase } from './linkDeviceConnection';
import { GbChannel, GbFrameParser } from './gbLinkSerialFrame';
import { buildEspFrame, EspFrame, EspFrameDecoder, EspFrameKind } from './switch/espWire';
import { clientFrame, command, RfuFrame, RfuFrameReader, RfuType, toGbFrames } from './switch/rfu';
import { Activity, CableTranslator, CMD_WORDS } from './switch/translator';
import { Refusal, ReverseTranslator } from './switch/reverse';
import { RfuLeader, Words } from './switch/leader';
import {DeviceType} from '../linkdevice.service';

// Native USB Serial/JTAG (S3, C3, C6), then dev-board USB-UART bridges (CP210x, CH34x, FTDI).
export const SWITCH_SERIAL_OPTIONS: SerialPortRequestOptions = {
  filters: [
    { usbVendorId: 0x303a },
    { usbVendorId: 0x10c4 },
    { usbVendorId: 0x1a86 },
    { usbVendorId: 0x0403 },
  ],
};

/** The Switch links with one other player: the board leads or joins a two-player group. */
export const SWITCH_PLAYERS = 2;

const BOOT_BANNER = new TextEncoder().encode('LDN_READY');
const HANDSHAKE_ATTEMPTS = 4;
// Output seen only while the chip boots: ROM banner, 2nd-stage bootloader log, firmware
// banner. The ROM prints at 115200, so at the console rate bootloader lines are the first
// readable ones.
const BOOT_SIGNS = /LDN_READY|ldn_bridge|rst:0x|ESP-ROM:|I \(\d+\) boot:/;
// Panic output printed before a crash reboot.
const CRASH_LINES = /^(Guru Meditation Error.*|abort\(\).*|ESP_ERROR_CHECK failed.*|assert failed.*|Backtrace:.*|Stack smashing.*|Task watchdog.*|E \(\d+\) task_wdt.*|Core +\d+ register dump:.*|PC +: .*|.*Interrupt wdt timeout.*)$/gm;

// Native USB ignores the baud rate. Behind a USB-UART bridge the console runs at 921600,
// needed for adapter traffic. The browser cannot change an open port's rate, so 115200 is
// tried second (older firmware, ROM, readable boot banners).
const NATIVE_VENDOR_ID = 0x303a;
const FAST_BAUD = 921600;
const SLOW_BAUD = 115200;

// Linux keeps tty settings between programs. After a VMIN=0 reader (pyserial, esptool) the
// browser's first read returns empty and is reported as a lost device. Replugging resets it.
const PORT_LOST_ADVICE = 'The browser lost the port the moment it opened it. On Linux this happens after another serial program has used the port: unplug the board and plug it back in, then connect again.';

/** One window per GBA frame, as a parent GBA clocks the link. */
const WINDOW_MS = 1000 / 59.7275;
const WINDOWS_PER_PACKET = 3;
const BLOCK_BYTES = 1 + CMD_WORDS * 2;
/** windows produced ahead of the clock */
const AHEAD = WINDOWS_PER_PACKET;
/** the adapter's pause before a new section */
const REOPEN_MS = 400;
const PUMP_MS = 8;
/**
 * After the other GBA left, the Switch's close still has to go out on the next wireless frames: a Cancel
 * before that cuts it off. The Switch doesn't leave the group itself afterwards, the board waits for the GBA's
 * side to close the link, which the Cancel does. So the link is reported closed once the close has gone out:
 * at least this long (a few frames, the close repeated as a GBA does) ...
 */
const CLOSE_SETTLE_MS = 300;
/** ... and at most this long, should the leader's queue not empty. */
const CLOSE_SEND_MS = 1000;
/**
 * In seat 0 the link-up is reported this long after StartHandshake. A GB-Link reports it only once its GBA answered
 * the handshake, frames later, and the other players' devices count on that: they follow the handshake their games
 * send, and a ConnectLink right after StartHandshake comes before their game started it.
 */
const PARENT_CONNECT_MS = 1000;
/** How long the other GBA's game has to close a link-up it refused the Switch from, before the page ends it. */
const REFUSAL_CLOSE_MS = 5000;
/**
 * While the page holds the adapter port, the board joins or hosts a room only while the page has written to it in
 * the last 10 s. Between link-ups the page sends nothing, e.g. while it waits for the Switch's group: polling the
 * board's state keeps it looking, as the board's own page does.
 */
const KEEP_ALIVE_MS = 5000;
// An adapter shows a GBA these statuses as the end of a section when they lead a command.
const CLOSING_STATUSES = new Set([0xff02, 0xff06, 0xff07]);

const isCloseKey = (words: Words) => words[0] === 0xcafe && (words[1] & 0xff) === 0x17;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Why the board could not be opened. */
export enum BoardError {
  PortBusy = 'port-busy',
  PortLost = 'port-lost',
  DownloadMode = 'download-mode',
  NoFirmware = 'no-firmware',
  CrashLoop = 'crash-loop',
}

export class BoardOpenError extends Error {
  constructor(message: string, readonly code: BoardError, readonly silent = false, readonly detail = '') {
    super(message);
    this.name = 'BoardOpenError';
  }
}

export interface BoardInfo {
  name: string;
  version: string;
  chip: string;
  transport: string;
  reset?: string;
}

/** Which of the prod.keys entries the board has stored. */
export interface KeyStatus {
  flags: Record<string, boolean>;
  complete: boolean;
}

/** Who the board's adapter port talks to: the page (host) or the board's own UART. */
enum AdapterPort {
  Host = 'host',
  Uart = 'uart',
}

/**
 * The page's part in the link, from its seat. Seat 0 is the parent: the Switch leads a
 * group the page joins. Seat 1 is the child: the page leads a group the Switch joins.
 */
export enum SwitchRole {
  Parent,
  Child,
}

enum OnlineState {
  Idle,
  AwaitPlayerSettings,
  Running,
}

interface PendingRequest {
  request: number;
  lines: string[];
  resolve: (lines: string[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** The cable side of the translator for the page's seat. */
interface CableGame {
  gameCommand(words: Words): void;
  nextCommand(): Words | null;
  reset(): void;
  ready(): boolean;
}

/**
 * A Nintendo Switch on the GB-Link ESP32 LDN board, as a GB-Link in online mode. The board
 * hosts or joins the Switch's local wireless room and passes the wireless adapter's frames
 * on; the page plays the GB-Link's online mode and translates between the cable link the
 * other player's game knows and the wireless link the Switch's game knows.
 */
export class SwitchLinkDevice extends LinkDeviceBase {
  private connected = false;

  // ---- the board's serial console
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private decoder = new EspFrameDecoder();
  private session = 0;
  private request = 0;
  private pending: PendingRequest | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private boardInfo: BoardInfo | null = null;
  private attached = false;
  private attaching = false;
  private bannerTail = new Uint8Array(0);
  /** last few KB as text, for crash reports */
  private recentText = '';
  private bannerSeen = false;
  private readEnded = false;
  /** chip output while not attached */
  private bootText = '';
  /** last time boot output was seen */
  private bootSignAt = 0;

  // ---- the online mode
  private state = OnlineState.Idle;
  private seat: number | null = null;
  private translator: CableTranslator | ReverseTranslator | null = null;
  private leader: RfuLeader | null = null;
  private game: CableGame | null = null;
  /** where the board's RFU frames go */
  private board: ((rfu: RfuFrame) => void) | null = null;
  private readonly gbParser = new GbFrameParser(512);
  private readonly rfuReader = new RfuFrameReader();
  private timers: ReturnType<typeof setInterval>[] = [];
  private bypass = false;

  // ---- the link section, as a GB-Link's online mode runs it
  /** a section is up */
  private sectionUp = false;
  /** reported our GBA ready, awaiting StartHandshake */
  private waiting = false;
  /** the handshake started: a child awaits seat 0's link, seat 0 its connectTimer */
  private handshake = false;
  /** the link ended for good (EXIT_ROOM) */
  private closed = false;
  /** the other GBA left the link: the Switch's close is going out, from closeSince */
  private closing = false;
  private closeSince = 0;
  /** the other GBA's game refused the Switch, from refusedAt: the link ends once its link-up closes */
  private refused = false;
  private refusedAt = 0;
  private readyAfter = 0;
  /** seat 0: reports the link-up (PARENT_CONNECT_MS) */
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  /** this section's windows not yet sent */
  private windows: Words[] = [];
  private cafeStreak = 0;
  private since = 0;
  /** windows made this section */
  private made = 0;
  private sentClose = false;
  private gotClose = false;
  private exitSeen = false;

  private readonly changeSubject = new Subject<void>();
  /** Something the wizard shows changed: the role, the Switch's progress. */
  readonly changes$: Observable<void> = this.changeSubject.asObservable();

  private readonly errorSubject = new Subject<string>();
  /** An error for the person: a session the Switch can't play, another room than the picked one, a refused trade. */
  readonly errors$: Observable<string> = this.errorSubject.asObservable();

  override type(): DeviceType {
    return DeviceType.Switch;
  }

  /**
   * Opens a port from navigator.serial.requestPort, and runs the board's handshake.
   * activity: the room picked for the link. In seat 1 the page leads a group for it; in either seat a Switch or
   * a game in another room disconnects the board.
   */
  static async open(port: SerialPort, activity: Activity): Promise<SwitchLinkDevice> {
    const device = new SwitchLinkDevice(port, activity);
    await device.openBoard();
    device.connected = true;
    return device;
  }

  private constructor(private readonly port: SerialPort, readonly activity: Activity) {
    super();
  }

  get info(): BoardInfo | null { return this.boardInfo; }
  get role(): SwitchRole | null {
    if (this.seat === null) return null;
    return this.seat === 0 ? SwitchRole.Parent : SwitchRole.Child;
  }
  /** The Switch is ready for the other player: in seat 0 its group is open, in seat 1 it waits in ours. */
  get switchReady(): boolean { return this.game?.ready() ?? false; }
  /** The other player's game has its link open. */
  get sectionOpen(): boolean { return this.sectionUp; }
  /** The board restarts, as it does after every Switch session: commands wait until it is back (changes$). */
  get restarting(): boolean { return this.connected && !this.attached; }

  /** Join even if the Switch's game can't link nationally with Emerald yet. */
  get bypassNationally(): boolean { return this.bypass; }
  set bypassNationally(value: boolean) {
    this.bypass = value;
    if (this.translator) this.translator.bypassNationally = value;
  }

  isConnected(): boolean {
    return this.connected;
  }

  // ---- LinkDeviceConnection

  async sendCommand(cmd: Command): Promise<boolean> {
    if (!this.connected) return false;
    switch (cmd.type) {
      case CommandType.Cancel:
        await this.stopOnline();
        return true;
      case CommandType.SetMode:
        return this.startOnline(cmd as SetModeCommand);
      case CommandType.PlayerSettings: {
        const { playerCount, playerIndex } = cmd as PlayerSettingsCommand;
        if (this.state !== OnlineState.AwaitPlayerSettings) return true;
        if (playerCount !== SWITCH_PLAYERS || playerIndex < 0 || playerIndex >= playerCount) {
          this.error(`This session is for ${playerCount} players. The Switch plays in two-player sessions.`);
          await this.stopOnline();
          return true;
        }
        this.state = OnlineState.Running;
        this.seat = playerIndex;
        this.setRole(playerIndex !== 0);
        this.maybeReady();
        return true;
      }
      case CommandType.StartHandshake:
        if (!this.waiting || !this.game) return true;
        this.waiting = false;
        this.game.reset();
        this.sentClose = this.gotClose = this.exitSeen = false;
        this.windows = [];
        this.cafeStreak = 0;
        // Seat 0's game links after PARENT_CONNECT_MS; a child's once seat 0 has (ConnectLink).
        this.handshake = true;
        if (this.seat === 0) {
          this.connectTimer = setTimeout(() => {
            this.connectTimer = null;
            if (!this.handshake) return;
            this.handshake = false;
            this.up();
          }, PARENT_CONNECT_MS);
        }
        return true;
      case CommandType.ConnectLink:
        if (this.seat === 0 || !this.handshake) return true;
        this.handshake = false;
        this.up();
        return true;
      default:
        return false;
    }
  }

  /** A packet of the other player's windows. */
  async sendData(data: DataArray): Promise<boolean> {
    this.deliver(data);
    return true;
  }

  async sendDataRaw(_data: Uint8Array): Promise<boolean> {
    return false;
  }

  async disconnect(): Promise<void> {
    if (!this.connected) return;
    // First, so the read loop's end isn't taken for an unplug
    this.connected = false;
    await this.stopOnline();
    await this.closePort();
    this.disconnectSubject.next();
  }

  // ---- the board

  /** Which prod.keys entries the board has, null when it didn't say. */
  async keyStatus(): Promise<KeyStatus | null> {
    const lines = await this.command('LDN_KEYS');
    const line = lines.find((l) => l.startsWith('LDN_KEYS '));
    return line ? parseKeyStatus(line) : null;
  }

  private async openBoard(): Promise<void> {
    const rates = ratesFor(this.port);
    let failure: BoardOpenError | null = null;
    for (let i = 0; i < rates.length; i++) {
      try {
        await this.openPort(rates[i]);
      } catch (error) {
        throw new BoardOpenError(error instanceof Error ? error.message : String(error), BoardError.PortBusy);
      }
      try {
        await this.attach(i === rates.length - 1);
        return;
      } catch (error) {
        failure = moreTelling(failure, asOpenError(error));
      }
      // A dev board can be left in the ROM's download mode by the way the operating
      // system moved DTR and RTS as the port opened; its 115200 output is unreadable
      // here. Restarting it into its firmware is the one way to know.
      if (rates[i] === FAST_BAUD && !this.readEnded && failure.code !== BoardError.CrashLoop) {
        try {
          await this.resetChip();
          await this.attach(true);
          return;
        } catch (error) {
          failure = moreTelling(failure, asOpenError(error));
        }
      }
      await this.closePort();
      if (failure.code === BoardError.PortLost || failure.code === BoardError.CrashLoop) break;
    }
    throw failure ?? new BoardOpenError('No bridge firmware answered on this port.', BoardError.NoFirmware, true);
  }

  // RTS without DTR holds EN low through the dev board's auto-reset circuit. DTR is let go
  // first and stays so: IO0 high as EN rises boots the firmware, not download mode.
  private async resetChip(): Promise<void> {
    this.bootText = '';
    this.bootSignAt = 0;
    try {
      await this.port.setSignals({ dataTerminalReady: false });
      await this.port.setSignals({ requestToSend: true });
      await sleep(100);
      await this.port.setSignals({ requestToSend: false });
    } catch { /* the chip stays as it is */ }
  }

  private async openPort(baudRate: number): Promise<void> {
    await this.port.open({ baudRate, bufferSize: 65536 });
    this.writer = this.port.writable!.getWriter();
    this.reader = this.port.readable!.getReader();
    this.readEnded = false;
    this.bootText = '';
    this.readLoop();
    // On dev boards DTR/RTS drive boot-select and reset, and the OS asserts both on open.
    // Releasing them also keeps the chip untouched on close. Reset is RTS without DTR, and
    // USB-UART chips change the pins one at a time, so RTS goes first. Native USB takes
    // both in one request.
    try {
      if (isNativeUsb(this.port)) {
        await this.port.setSignals({ dataTerminalReady: false, requestToSend: false });
      } else {
        await this.port.setSignals({ requestToSend: false });
        await this.port.setSignals({ dataTerminalReady: false });
      }
    } catch { /* not every port has the lines */ }
  }

  /**
   * Binary mode, session id, device info. Opening the port can reset the chip, so the
   * handshake is retried until the firmware has booted.
   */
  private async attach(lastChance = true): Promise<void> {
    this.attached = false;
    this.attaching = true;
    try {
      let hello: string | null = null;
      for (let attempt = 0; attempt < HANDSHAKE_ATTEMPTS && !hello; attempt++) {
        this.decoder = new EspFrameDecoder();
        const justBooted = this.bannerSeen;
        this.bannerSeen = false;
        await sleep(attempt === 0 || justBooted ? 150 : 600);
        // Port lost before any output: OS problem. Lost after output: the chip, e.g.
        // one with nothing to run restarts every few seconds and its native USB drops.
        if (this.readEnded) throw this.bootText ? this.silenceExplained() : new BoardOpenError(PORT_LOST_ADVICE, BoardError.PortLost);
        await this.writeRaw(new TextEncoder().encode('\nLDN_BINARY\n\0'));
        await sleep(200);
        const lines = await this.command('LDN_HELLO', 700, true);
        hello = lines.find((line) => line.startsWith('LDN_HELLO')) ?? null;
        if (this.bannerSeen) hello = null;   // rebooted mid-handshake, retry
        if (!hello && !this.worthAnotherTry(attempt, lastChance)) break;
      }
      if (!hello) throw this.silenceExplained();
      this.session = ((Date.now() & 0x7fffffff) | 1) >>> 0;
      await this.command(`LDN_BEGIN ${this.session.toString(16).padStart(8, '0')}`, 2000, true);
      const info = await this.command('LDN_INFO', 2000, true);
      this.boardInfo = parseInfo(info.find((line) => line.startsWith('LDN_INFO')) ?? '');
      const boot = info.map((line) => line.match(/^LDN_BOOT reset=(\S+)/)).find(Boolean);
      if (this.boardInfo && boot) this.boardInfo.reset = boot[1];
      this.attached = true;
    } finally {
      this.attaching = false;
    }
  }

  // Running firmware answers within milliseconds, so keep waiting only while the chip is
  // visibly booting. Other firmware, a bootloader or a crash stop at once. Plain silence
  // gets one more try, only at the last rate.
  private worthAnotherTry(attempt: number, lastChance: boolean): boolean {
    const text = this.bootText;
    if (/waiting for download|invalid header|No bootable app|ESP_ERROR_CHECK failed|abort\(\) was called|Guru Meditation/i.test(text)) return false;
    const project = text.match(/Project name:\s+(\S+)/)?.[1];
    if (project && !project.startsWith('ldn_bridge')) return false;
    // Recent boot output only: this firmware answers ~1 s after reset, other firmware never.
    if (BOOT_SIGNS.test(text)) return Date.now() - this.bootSignAt < 3000;
    return lastChance && attempt === 0 && text.length === 0;
  }

  // Explains a failed handshake from the chip's output: ROM download mode, or firmware that
  // aborts at start-up and restarts (equally silent from outside).
  private silenceExplained(): BoardOpenError {
    const text = this.bootText;
    if (/waiting for download/i.test(text)) {
      return new BoardOpenError('The chip is sitting in its bootloader.', BoardError.DownloadMode);
    }
    // No bootloader or no app: an empty board restarting endlessly, not a crash loop.
    if (/invalid header|No bootable app/i.test(text)) {
      return new BoardOpenError('No bridge firmware answered on this port.', BoardError.NoFirmware);
    }
    const crash = text.match(/ESP_ERROR_CHECK failed[^\r\n]*|abort\(\) was called[^\r\n]*|Guru Meditation Error[^\r\n]*|Brownout detector was triggered/);
    const restarts = (text.match(/rst:0x/g) ?? []).length;
    if (crash || restarts >= 2) {
      const detail = ['file:', 'func:', 'expression:']
        .map((label) => text.match(new RegExp(`${label}[^\\r\\n]*`))?.[0]).filter(Boolean).join(' ');
      return new BoardOpenError('The firmware on this board crashes as it starts, and restarts.', BoardError.CrashLoop, false,
        [crash?.[0], detail].filter(Boolean).join(' '));
    }
    const project = text.match(/Project name:\s+(\S+)/)?.[1];
    if (project && !project.startsWith('ldn_bridge')) {
      return new BoardOpenError(`This board is running other firmware (${project}).`, BoardError.NoFirmware);
    }
    return new BoardOpenError('No bridge firmware answered on this port.', BoardError.NoFirmware, true);
  }

  private async readLoop(): Promise<void> {
    const reader = this.reader;
    if (!reader) return;
    try {
      while (reader === this.reader) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.length === 0) continue;
        if (!this.attached) {
          const text = new TextDecoder().decode(value);
          this.bootText = (this.bootText + text).slice(-16384);
          // Includes earlier text so a sign split across reads is found.
          if (BOOT_SIGNS.test(this.bootText.slice(-(text.length + 32)))) this.bootSignAt = Date.now();
        }
        this.watchForReboot(value);
        // A page error on one frame is not a port failure. Keep reading, or the
        // board would look unplugged.
        for (const frame of this.decoder.push(value)) {
          try {
            this.handleFrame(frame);
          } catch (error) {
            console.error('Switch board frame failed:', error);
          }
        }
      }
    } catch {
      // Port gone, or closePort() cancelled the read.
    }
    this.readEnded = true;
    if (reader === this.reader) this.lost();
  }

  /** The board was unplugged, or came back from a restart without answering. */
  private async lost(): Promise<void> {
    if (!this.connected) return;
    this.connected = false;
    // Gone: nothing more goes to the board, nor waits for its answer
    this.attached = false;
    this.finishPending();
    await this.stopOnline();
    await this.closePort();
    this.disconnectSubject.next();
  }

  // A software restart keeps the USB port open. The boot banner is the only sign the chip
  // is back in text mode and needs a new handshake.
  private watchForReboot(chunk: Uint8Array): void {
    this.recentText = (this.recentText + new TextDecoder().decode(chunk)).slice(-6144);
    const joined = new Uint8Array(this.bannerTail.length + chunk.length);
    joined.set(this.bannerTail, 0);
    joined.set(chunk, this.bannerTail.length);
    this.bannerTail = joined.slice(Math.max(0, joined.length - (BOOT_BANNER.length - 1)));
    if (indexOf(joined, BOOT_BANNER) < 0) return;
    this.bannerSeen = true;
    if (this.attaching) this.finishPending();   // sent before boot, no reply coming
    if (!this.attached || this.attaching) return;
    this.attached = false;
    const report = this.recentText.match(CRASH_LINES);
    this.recentText = '';
    if (report) this.log(`the board crashed: ${report.map((l) => l.trim()).join(' | ')}`);
    this.log('the board restarted');
    this.changed();
    sleep(1200)
      .then(() => this.attach())
      .then(() => this.reattached())
      .catch((error) => {
        console.error('The Switch board did not come back after its restart:', error);
        this.lost();
      });
  }

  /** Back after the restart at the end of a Switch session: the adapter port is ours again. */
  private async reattached(): Promise<void> {
    this.log('the board is back');
    this.changed();
    if (this.state === OnlineState.Idle) return;
    if (!(await this.setAdapterPort(AdapterPort.Host))) this.log('the board did not hand over its adapter port');
  }

  private handleFrame(frame: EspFrame): void {
    if (frame.kind === EspFrameKind.AdapterOut) {
      this.adapterFrame(frame.payload);
      return;
    }
    if (frame.kind !== EspFrameKind.Response && frame.kind !== EspFrameKind.Event) return;
    const text = new TextDecoder().decode(frame.payload).trim();
    const pending = this.pending;
    if (pending && frame.request === pending.request) {
      if (text === 'LDN_DONE') {
        clearTimeout(pending.timer);
        this.pending = null;
        pending.resolve(pending.lines);
      } else {
        pending.lines.push(text);
      }
      return;
    }
    // Room advertisements come four times a second
    if (text && text !== 'LDN_DONE' && !text.startsWith('LDN_ADV ') && !text.startsWith('LDN_ROOM ')) this.log(text);
  }

  /**
   * One request at a time, per protocol. Resolves with the reply lines, or whatever arrived
   * before the timeout. Before attach only handshake commands may run.
   */
  private command(text: string, timeoutMs = 2000, handshake = false): Promise<string[]> {
    const run = () => new Promise<string[]>((resolve, reject) => {
      if (!this.writer) { reject(new Error('Not connected')); return; }
      if (!this.attached && !handshake) { reject(new Error('The ESP32 board is restarting')); return; }
      const request = (this.request = (this.request % 0x7fffffff) + 1);
      const entry: PendingRequest = {
        request,
        lines: [],
        resolve,
        timer: setTimeout(() => {
          if (this.pending === entry) this.pending = null;
          resolve(entry.lines);
        }, timeoutMs),
      };
      this.pending = entry;
      this.writeRaw(buildEspFrame(EspFrameKind.Command, request, this.session, new TextEncoder().encode(text)))
        .catch((error) => { clearTimeout(entry.timer); if (this.pending === entry) this.pending = null; reject(error); });
    });
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private finishPending(): void {
    const pending = this.pending;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending = null;
    pending.resolve(pending.lines);
  }

  /** Adapter bytes to the bridge (kind 7). */
  private sendAdapter(bytes: Uint8Array): void {
    if (!this.attached) return;
    this.writeRaw(buildEspFrame(EspFrameKind.AdapterIn, 0, this.session, bytes)).catch(() => undefined);
  }

  private writeRaw(bytes: Uint8Array): Promise<void> {
    if (!this.writer) return Promise.reject(new Error('Not connected'));
    return this.writer.write(bytes);
  }

  private async setAdapterPort(where: AdapterPort): Promise<boolean> {
    const moved = `LDN_ADAPTER ${where}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      let lines: string[];
      let current: string[];
      try {
        lines = await this.command(moved);
        if (lines.includes(moved)) return true;
        current = await this.command('LDN_ADAPTER');
        if (current.includes(moved)) return true;
      } catch {
        // Not connected, or restarting: a later reattach claims the port again
        return false;
      }
      this.log(`the board answered ${moved} with: ${[...lines, ...current].join(' | ') || 'nothing'}`);
    }
    return false;
  }

  private async closePort(): Promise<void> {
    const reader = this.reader;
    const writer = this.writer;
    this.reader = null;
    this.writer = null;
    this.attached = false;
    this.finishPending();
    try { await reader?.cancel(); } catch { /* already gone */ }
    try { reader?.releaseLock(); } catch { /* already released */ }
    try { writer?.releaseLock(); } catch { /* already released */ }
    try { await this.port.close(); } catch { /* already closed */ }
  }

  // ---- the online mode

  private async startOnline(setMode: SetModeCommand): Promise<boolean> {
    if (setMode.mode !== LinkMode.onlineLink) return false;
    await this.stopOnline();
    if (!(await this.setAdapterPort(AdapterPort.Host))) {
      this.log('the board did not hand over its adapter port');
      return false;
    }
    this.state = OnlineState.AwaitPlayerSettings;
    this.closed = false;
    this.closing = false;
    this.refused = false;
    this.readyAfter = 0;
    this.timers.push(setInterval(() => this.pump(), PUMP_MS));
    this.timers.push(setInterval(() => this.keepAlive(), KEEP_ALIVE_MS));
    this.emitStatus(LinkStatus.DeviceReady);
    this.emitStatus(LinkStatus.AwaitPlayerSettings);
    this.changed();
    return true;
  }

  /** Asks the board for its state, so it goes on looking for a room (KEEP_ALIVE_MS). */
  private keepAlive(): void {
    if (!this.attached) return;
    this.command('LDN_BRIDGE_STATUS', 1500).catch(() => undefined);
  }

  /** Ends the online mode, as a Cancel does, and gives the board its adapter port back. */
  private async stopOnline(): Promise<void> {
    if (this.state === OnlineState.Idle) return;
    this.state = OnlineState.Idle;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    if (this.connectTimer !== null) clearTimeout(this.connectTimer);
    this.connectTimer = null;
    try {
      if (this.leader) this.leader.close();
      else if (this.translator instanceof CableTranslator && this.translator.joined) this.sendAdapter(toGbFrames(command(RfuType.Disconnect, 0)));
    } catch { /* the board is gone */ }
    this.board = null;
    this.translator = null;
    this.leader = null;
    this.game = null;
    this.seat = null;
    this.sectionUp = this.waiting = this.handshake = this.closing = this.refused = false;
    this.windows = [];
    this.emitStatus(LinkStatus.LinkClosed);
    this.changed();
    await sleep(150);
    if (this.attached) await this.setAdapterPort(AdapterPort.Uart);
  }

  /** The translator for the page's seat. */
  private setRole(child: boolean): void {
    const toBoard = (frame: Uint8Array) => this.sendAdapter(toGbFrames(frame));
    const log = (message: string) => this.log(message);
    if (!child) {
      this.log('the other Game Boy Advance is the child: this page joins the Switch\'s group')
      const translator = new CableTranslator({
        send: (payload) => toBoard(clientFrame(payload)),
        connect: (devid) => toBoard(command(RfuType.ConnectReq, devid)),
        disconnect: () => toBoard(command(RfuType.Disconnect, 0)),
        log,
        holdJoin: true,
        packetMs: WINDOW_MS,
        activity: this.activity,
      });
      translator.onLinked = () => this.changed();
      translator.onWrongRoom = (room) => this.fail(`The Switch is in the ${ROOM_NAMES[room]}, but the ${ROOM_NAMES[this.activity]} was picked.`);
      translator.onOtherChoice = (linkType) => this.fail(otherChoiceText(linkType, this.activity));
      translator.bypassNationally = this.bypass;
      this.translator = translator;
      this.board = (rfu) => translator.boardFrame(rfu);
      this.timers.push(setInterval(() => translator.frame(), WINDOW_MS));
      this.game = {
        gameCommand: (words) => translator.gameCommand(words),
        nextCommand: () => translator.nextCommand(),
        reset: () => translator.cableReset(),
        // Ready once the Switch leads a group the page has seen. Joining, and the player exchange, come after.
        ready: () => translator.readyToLink,
      };
    } else {
      this.log('the other Game Boy Advance is the parent: the Switch joins this page\'s group')
      const leader = this.leader = new RfuLeader({ send: toBoard, log });
      const translator = new ReverseTranslator({ leader, activity: this.activity, log, packetMs: WINDOW_MS });
      translator.onReady = () => this.changed();
      translator.onOtherChoice = (linkType) => this.fail(otherChoiceText(linkType, this.activity));
      // The other GBA's game shows its own message and closes the link-up; the link then ends (endSection)
      translator.onRefused = (reason) => {
        this.refused = reason !== null;
        this.refusedAt = performance.now();
        if (reason) this.error(refusalText(reason));
        this.changed();
      };
      const joined = leader.onJoined;
      leader.onJoined = (data) => { joined?.(data); this.changed(); };
      leader.onClosed = () => { log('the Switch left the group'); this.changed(); };
      translator.bypassNationally = this.bypass;
      this.translator = translator;
      this.board = (rfu) => leader.boardFrame(rfu);
      translator.openGroup();
      this.timers.push(setInterval(() => leader.tick(), WINDOW_MS));
      this.game = {
        gameCommand: (words) => translator.gameCommand(words),
        nextCommand: () => translator.nextCommand(),
        reset: () => translator.cableReset(),
        // Ready once the Switch waits in the page's group.
        ready: () => translator.ready,
      };
    }
    this.changed();
  }

  private adapterFrame(bytes: Uint8Array): void {
    for (const frame of this.gbParser.push(bytes)) {
      if (frame.channel !== GbChannel.Data) continue;
      for (const rfu of this.rfuReader.push(frame.payload)) this.board?.(rfu);
    }
  }

  /** Our GBA is reported ready only once its Switch is. */
  private maybeReady(): void {
    if (this.state !== OnlineState.Running || !this.game || this.sectionUp || this.waiting || this.handshake || this.closed || this.closing) return;
    if (performance.now() < this.readyAfter || !this.game.ready()) return;
    this.waiting = true;
    this.emitStatus(LinkStatus.HandshakeReceived);
    this.log('ready for the other Game Boy Advance');
  }

  private up(): void {
    this.since = performance.now();
    this.made = 0;
    this.sectionUp = true;
    this.emitStatus(LinkStatus.LinkConnected);
    this.log('the other Game Boy Advance\'s link is open');
    this.changed();
  }

  /**
   * The other player's windows, each as its command for our game. An adapter drops what
   * comes between sections; a child's keeps what its parent sends during the handshake.
   */
  private deliver(data: DataArray): void {
    const game = this.game;
    if (!game || (!this.sectionUp && !this.handshake) || data.length !== DATA_ARRAY_LENGTH) return;
    for (let o = 0; o < DATA_ARRAY_LENGTH; o += BLOCK_BYTES) {
      if (data[o] === this.seat || data[o] >= SWITCH_PLAYERS) continue;
      const words: Words = [];
      for (let i = 0; i < CMD_WORDS; i++) words.push((data[o + 1 + i * 2] & 0xff) | (data[o + 2 + i * 2] & 0xff) << 8);
      if (CLOSING_STATUSES.has(words[0])) words[0] = 0x5fff;
      if (!words.some((w) => w)) continue;
      if (words[0] === 0x5fff) this.gotClose = true;
      if (isCloseKey(words)) this.exitSeen = true;
      game.gameCommand(words);
    }
    this.checkClose();
  }

  /** Our game's windows at a parent GBA's pace, three to a packet. */
  private pump(): void {
    if (this.closing) { this.finishClose(); return; }
    if (this.refused && this.sectionUp && performance.now() - this.refusedAt > REFUSAL_CLOSE_MS) {
      this.log('the other Game Boy Advance didn\'t close the link-up it refused: ending the link');
      this.endSection();
      return;
    }
    if (!this.sectionUp || !this.game) { this.maybeReady(); return; }
    const due = Math.floor((performance.now() - this.since) / WINDOW_MS) + AHEAD;
    while (this.made < due) {
      let words = (this.game.nextCommand() ?? new Array<number>(CMD_WORDS).fill(0)).map((w) => w & 0xffff);
      if (words[0] === 0x5fff) this.sentClose = true;
      if (isCloseKey(words)) this.exitSeen = true;
      // Like the adapter: from the second "no key" report in a row, the window goes empty.
      if (words[0] === 0xcafe && words[1] === 0x11) {
        if (this.cafeStreak++ > 0) words = new Array<number>(CMD_WORDS).fill(0);
      } else {
        this.cafeStreak = 0;
      }
      this.windows.push(words);
      this.made++;
      if (this.windows.length === WINDOWS_PER_PACKET) this.flush();
      if (this.checkClose()) return;
    }
  }

  /**
   * A packet of our windows, those not filled left at zero (seat 0, no command), as the
   * adapter leaves them; one with no command in it is not sent.
   */
  private flush(): void {
    const windows = this.windows;
    this.windows = [];
    if (!windows.some((words) => words.some((w) => w))) return;
    const data = new Uint8Array(DATA_ARRAY_LENGTH);
    windows.forEach((words, b) => {
      const o = b * BLOCK_BYTES;
      data[o] = this.seat ?? 0;
      words.forEach((w, i) => { data[o + 1 + i * 2] = w & 0xff; data[o + 2 + i * 2] = w >> 8; });
    });
    this.emitData(data);
  }

  /**
   * A command whose first word is 0x5FFF, sent and received, ends the section, as the
   * adapter does; EXIT_ROOM before it ends the link.
   */
  private checkClose(): boolean {
    if (!this.sectionUp || !this.sentClose || !this.gotClose) return false;
    this.endSection();
    return true;
  }

  /**
   * Ends the section. After EXIT_ROOM, or a link-up the other GBA's game refused the Switch from, the link ends
   * with it, as when the player leaves the room; otherwise the next section opens after the adapter's pause.
   */
  private endSection(): void {
    this.flush();
    this.sectionUp = false;
    if (this.exitSeen || this.refused) {
      // LinkClosed waits for the Switch (finishClose): the client renews the session on it
      this.closing = true;
      this.closeSince = performance.now();
      this.log(this.refused
        ? 'the other Game Boy Advance refused the Switch: ending the link'
        : 'the other Game Boy Advance left the link: sending the Switch its close');
    } else {
      this.emitStatus(LinkStatus.LinkReconnecting);
      this.readyAfter = performance.now() + REOPEN_MS;
    }
    this.changed();
  }

  /** The link is over once the Switch's close has gone out: the leader's queue is empty, after a few frames. */
  private finishClose(): void {
    const since = performance.now() - this.closeSince;
    const sent = !this.leader || this.leader.queued === 0;
    if (since < CLOSE_SETTLE_MS || (!sent && since < CLOSE_SEND_MS)) return;
    this.closing = false;
    this.closed = true;
    this.log(sent ? 'the Switch has its close: the link is over' : 'the Switch\'s close didn\'t go out in time: the link is over');
    this.emitStatus(LinkStatus.LinkClosed);
    this.changed();
  }

  /**
   * Statuses and packets go out after the current call returns, as a GB-Link's come back over USB: a client
   * that commands several devices in one go (LocalLinkSession) reaches them all before any of them answers.
   */
  private emitStatus(status: LinkStatus): void {
    this.post(() => this.statusSubject.next(status));
  }

  protected override emitData(bytes: Uint8Array): void {
    this.post(() => super.emitData(bytes));
  }

  private outbox: (() => void)[] = [];

  private post(send: () => void): void {
    this.outbox.push(send);
    if (this.outbox.length > 1) return;
    queueMicrotask(() => {
      const sends = this.outbox;
      this.outbox = [];
      for (const next of sends) next();
    });
  }

  private changed(): void {
    this.changeSubject.next();
  }

  private error(text: string): void {
    this.log(text);
    this.errorSubject.next(text);
  }

  /** The link can't go on: says why, closes the link and disconnects the board. */
  private async fail(text: string): Promise<void> {
    if (!this.connected) return;
    this.error(text);
    await this.disconnect();
  }

  private log(message: string): void {
    console.log(`[Switch] ${message}`);
  }
}

function safeInfo(port: SerialPort): Partial<SerialPortInfo> {
  try { return port.getInfo(); } catch { return {}; }
}

function isNativeUsb(port: SerialPort): boolean {
  return safeInfo(port).usbVendorId === NATIVE_VENDOR_ID;
}

function ratesFor(port: SerialPort): number[] {
  return isNativeUsb(port) ? [SLOW_BAUD] : [FAST_BAUD, SLOW_BAUD];
}

function asOpenError(error: unknown): BoardOpenError {
  if (error instanceof BoardOpenError) return error;
  return new BoardOpenError(error instanceof Error ? error.message : String(error), BoardError.NoFirmware, true);
}

// Of two failed attempts, the one whose output said why; plain silence at a later rate
// says less than what the chip printed at an earlier one.
function moreTelling(earlier: BoardOpenError | null, later: BoardOpenError): BoardOpenError {
  return earlier && later.silent && !earlier.silent ? earlier : later;
}

function parseInfo(line: string): BoardInfo | null {
  // LDN_INFO frlg-ldn-bridge 2.0.0 chip=esp32s3 transport=USB Serial/JTAG
  const match = line.match(/^LDN_INFO (\S+) (\S+) chip=(\S+) transport=(.+)$/);
  return match ? { name: match[1], version: match[2], chip: match[3], transport: match[4] } : null;
}

// "LDN_KEYS kek=1 gen=1 master00=1 master12=1 protocol1=1 protocol3=1" -> flags
function parseKeyStatus(line: string): KeyStatus {
  const flags: Record<string, boolean> = {};
  for (const part of line.split(/\s+/).slice(1)) {
    const [name, value] = part.split('=');
    if (name) flags[name] = value === '1';
  }
  const complete = ['kek', 'gen', 'master00', 'master12', 'protocol1', 'protocol3'].every((k) => flags[k]);
  return { flags, complete };
}

export const ROOM_NAMES: Record<number, string> = {
  [Activity.Trade]: 'Trade Center',
  [Activity.BattleSingle]: 'Colosseum (single battle)',
  [Activity.BattleDouble]: 'Colosseum (double battle)',
};

const ROOM_OF_LINK_TYPE: Record<number, Activity> = {
  0x1133: Activity.Trade,
  0x2233: Activity.BattleSingle,
  0x2244: Activity.BattleDouble,
};

function otherChoiceText(linkType: number, picked: Activity): string {
  const theirs = ROOM_OF_LINK_TYPE[linkType];
  const room = theirs === undefined ? 'another room' : `the ${ROOM_NAMES[theirs]}`;
  return `The other player chose ${room}, but the ${ROOM_NAMES[picked]} was picked.`;
}

function refusalText(reason: Refusal): string {
  return reason === Refusal.EmeraldNotChampion
    ? 'Emerald trades with FireRed and LeafGreen only after its player is Champion.'
    : 'Emerald trades with the Switch\'s game only after it has finished the Sevii Islands story.';
}

function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let k = 0; k < needle.length; k++) if (haystack[i + k] !== needle[k]) continue outer;
    return i;
  }
  return -1;
}
