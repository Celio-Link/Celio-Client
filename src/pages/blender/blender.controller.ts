import { computed, DestroyRef, effect, inject, Injectable, linkedSignal, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { BlenderLinkDevice } from '../../services/linkDevice/blender.linkDevice';
import { DeviceType, LinkDeviceService } from '../../services/linkdevice.service';
import { ToastService, ToastType } from '../../services/toast.service';
import { Berry } from '../../shared/blender/berries';
import { FRAME_RATE, HitCounts, rankSeats } from '../../shared/blender/blenderEngine';
import { BlenderEvent, BlenderPhase } from '../../shared/blender/blenderPlayer';
import { BlenderSession } from '../../shared/blender/blenderSession';
import { calculatePokeblock, Pokeblock } from '../../shared/blender/pokeblock';
import { CELIO, LinkTrainer } from '../../shared/gameLink';
import { StatusEmitter } from '../../shared/linkExchange/statusEmitter/statusEmitter';
import { BlenderStage, introFrames } from './blenderStage';

// 'connect': no device yet, 'ready': Start links it, 'linked': the simulated players are on the cable,
// 'ending': the device is leaving link mode, which takes a moment when it doesn't answer
export enum BlenderStep {
  Connect = 'connect',
  Ready = 'ready',
  Linked = 'linked',
  Ending = 'ending',
}

/** The devices with a Berry Blender: only Ruby, Sapphire and Emerald have one, not the Switch's games. */
export const BLENDER_DEVICES: readonly DeviceType[] = [DeviceType.Gba, DeviceType.Mgba, DeviceType.Browser];

/** Who can join the game's player: the PC system's people. */
export const TRAINERS: readonly LinkTrainer[] = [CELIO, { name: 'BILL', id: 22222 }, { name: 'LANETTE', id: 33333 }];

const NO_BERRIES: readonly (Berry | null)[] = TRAINERS.map(() => null);

/** From the game asking for the berries to the end of the blending they are what they are. */
const BERRIES_IN_USE: readonly BlenderPhase[] = [
  BlenderPhase.AwaitBerries, BlenderPhase.Intro, BlenderPhase.AwaitStart, BlenderPhase.Blending,
];

/** A simulated player on the cable. */
interface LinkedPlayer {
  /** In TRAINERS. */
  index: number;
  device: BlenderLinkDevice;
}

export interface BlendRank {
  name: string;
  berry: Berry;
  hits: HitCounts;
}

export interface BlendResult {
  /** From the first place. */
  ranking: BlendRank[];
  /** The game's own measurements. */
  maxRpm: number;
  frames: number;
  pokeblock: Pokeblock;
}

/** After its last round the game has closed its link, but still needs the simulated players' goodbye. In ms. */
const GOODBYE_TIME = 2000;

const frameTime = (frames: number) => (frames * 1000) / FRAME_RATE;

@Injectable()
export class BlenderController {
  private readonly toastService = inject(ToastService);
  private readonly linkDeviceService = inject(LinkDeviceService);

  readonly stage = new BlenderStage(
    matchMedia('(prefers-reduced-motion: reduce)').matches,
    (seat) => this.session?.press(seat),
  );

  readonly step = signal<BlenderStep>(BlenderStep.Connect);
  readonly phase = signal<BlenderPhase | null>(null);
  readonly gameName = signal('');
  /** Shown from when the blender stands still until the next round. */
  readonly result = signal<BlendResult | null>(null);
  /** How the last link ended. */
  readonly notice = signal<string | null>(null);
  /** The connected device can't have a game with a blender. */
  readonly unsupportedDevice = signal(false);
  /** The game's save breaks off if the link ends now. */
  readonly saving = computed(() => this.phase() === BlenderPhase.Saving);

  /** The berry of each of the TRAINERS. The ones with a berry are emulated when the link starts. */
  readonly berries = signal(NO_BERRIES);
  /** The one of them whose berry is being chosen. */
  readonly choosing = signal<number | null>(null);
  /** The berry pointed at meanwhile. */
  readonly preview = linkedSignal<number | null, Berry | null>({ source: this.choosing, computation: () => null });
  readonly playerCount = computed(() => 1 + this.berries().filter((berry) => berry).length);
  readonly canStart = computed(() => this.step() === BlenderStep.Ready && this.playerCount() > 1);
  /** The players of a link stay the same until it ends: the game counts them when it links up. */
  readonly canRemove = computed(() => this.step() === BlenderStep.Connect || this.step() === BlenderStep.Ready);

  private statusEmitter: StatusEmitter | undefined;
  private session: BlenderSession | undefined;
  private sessionEvents: Subscription | undefined;
  /** The end of the last session. */
  private ending: Promise<void> = Promise.resolve();
  /** By their seats, from 1. */
  private players: readonly LinkedPlayer[] = [];
  /** The berries in the blender, by seat. */
  private blended: readonly Berry[] = [];
  /** The game's player doesn't blend again: the link ends once the game has saved and closed it. */
  private lastRound = false;
  /** What the intro, the slowing blender or the goodbye does when it is done. */
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // The game has taken the berries, or the link has ended meanwhile
    effect(() => {
      const choosing = this.choosing();
      if (choosing !== null && !this.canChoose(choosing)) this.choosing.set(null);
    });
    const warnWhileSaving = (event: BeforeUnloadEvent) => {
      if (this.saving()) event.preventDefault();
    };
    addEventListener('beforeunload', warnWhileSaving);
    inject(DestroyRef).onDestroy(() => {
      removeEventListener('beforeunload', warnWhileSaving);
      const statusEmitter = this.statusEmitter;
      this.endSession().finally(() => statusEmitter?.destroy());
    });
  }

  async selectDevice(statusEmitter: StatusEmitter): Promise<void> {
    // Another game in the in-browser emulator comes without a disconnect of the one before
    const previous = this.statusEmitter;
    this.statusEmitter = statusEmitter;
    this.step.set(BlenderStep.Ending);
    await this.endSession();
    previous?.destroy();
    if (this.statusEmitter !== statusEmitter) return;
    // A Switch that another page has connected is still there
    const device = this.linkDeviceService.getConnection(0)?.type();
    this.unsupportedDevice.set(!!device && !BLENDER_DEVICES.includes(device));
    this.step.set(this.unsupportedDevice() ? BlenderStep.Connect : BlenderStep.Ready);
  }

  async disconnectDevice(): Promise<void> {
    const statusEmitter = this.statusEmitter;
    this.statusEmitter = undefined;
    this.unsupportedDevice.set(false);
    this.step.set(BlenderStep.Connect);
    await this.endSession();
    statusEmitter?.destroy();
  }

  async startLink(): Promise<void> {
    if (!this.statusEmitter || !this.canStart()) return;
    this.players = this.berries().flatMap((berry, index) =>
      berry ? [{ index, device: new BlenderLinkDevice(TRAINERS[index], berry) }] : []);
    const session = (this.session = new BlenderSession(this.statusEmitter, this.players.map(({ device }) => device)));
    this.sessionEvents = session.events$.subscribe((event) => this.onEvent(event));
    this.step.set(BlenderStep.Linked);
    this.phase.set(BlenderPhase.AwaitGame);
    try {
      await session.start();
    } catch (error) {
      if (this.session !== session) return;
      this.toastService.show(String((error as Error)?.message ?? error), ToastType.Error, 4000);
      console.error(error);
      await this.stopLink();
    }
  }

  /** Ends the link; the device stays connected, for Start to link it again. */
  async stopLink(): Promise<void> {
    const statusEmitter = this.statusEmitter;
    if (!statusEmitter || !this.confirmLeaving()) return;
    this.step.set(BlenderStep.Ending);
    await this.endSession();
    if (this.statusEmitter === statusEmitter) this.step.set(BlenderStep.Ready);
  }

  /** Ends the link after the last round. Until then the result stays, for a last look at it. */
  private returnToDefault(): void {
    this.step.set(BlenderStep.Ending);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.berries.set(NO_BERRIES);
      void this.stopLink();
    }, GOODBYE_TIME);
  }

  /** Whether the link may end: asks while the game saves. */
  confirmLeaving(): boolean {
    return !this.saving() || confirm('Your game is still saving. End the link anyway? Its save may break.');
  }

  /** Whether this one of the TRAINERS can get a berry, or another one. */
  canChoose(index: number): boolean {
    if (this.canRemove()) return true;
    if (this.step() !== BlenderStep.Linked || !this.berries()[index]) return false;
    return !BERRIES_IN_USE.includes(this.phase()!);
  }

  /** Null: the player isn't emulated. */
  chooseBerry(index: number, berry: Berry | null): void {
    if (berry ? !this.canChoose(index) : !this.canRemove()) return;
    this.berries.update((berries) => berries.map((old, i) => (i === index ? berry : old)));
    const linked = this.players.find((player) => player.index === index);
    if (linked && berry) linked.device.partner.berry = berry;
  }

  private endSession(): Promise<void> {
    if (this.session) this.ending = this.session.stop();
    this.session = undefined;
    this.players = [];
    this.sessionEvents?.unsubscribe();
    this.phase.set(null);
    this.gameName.set('');
    this.notice.set(null);
    this.lastRound = false;
    this.clearRound();
    return this.ending;
  }

  private clearRound(): void {
    clearTimeout(this.timer);
    this.result.set(null);
    this.stage.idle();
  }

  private onEvent(event: BlenderEvent): void {
    switch (event.type) {
      case 'phase':
        this.onPhase(event.phase);
        break;
      case 'opponent':
        this.gameName.set(event.name);
        break;
      case 'gameBerry':
        this.blended = [event.berry, ...this.players.map(({ device }) => device.partner.berry)];
        break;
      case 'clock':
        this.stage.clock(event.gameFrame, performance.now());
        break;
      case 'score':
        this.stage.gamePressed(event.score, event.gameFrame, performance.now());
        break;
      case 'result':
        this.onResult(event.frames, event.maxRpm);
        break;
      case 'decision':
        this.lastRound = !event.again;
        break;
      case 'otherRoom':
        this.toastService.show('Only the BERRY BLENDER of Ruby, Sapphire and Emerald works here.', ToastType.Warning, 6000);
        break;
    }
  }

  private onPhase(phase: BlenderPhase): void {
    const previous = this.phase();
    this.phase.set(phase);
    switch (phase) {
      case BlenderPhase.AwaitGame:
        if (previous === BlenderPhase.AwaitGame) return;
        if (this.lastRound) {
          this.returnToDefault();
          return;
        }
        this.clearRound();
        this.notice.set('The link has ended.');
        break;
      case BlenderPhase.Linkup:
      case BlenderPhase.ChooseBerry:
        this.notice.set(null);
        this.clearRound();
        break;
      case BlenderPhase.AwaitBerries:
        this.stage.open();
        break;
      case BlenderPhase.Intro: {
        // A timer rather than the drawing, which stops while the page is in the background
        this.stage.intro(this.blended, this.names(), performance.now());
        const session = this.session;
        this.timer = setTimeout(() => session?.introFinished(), frameTime(introFrames(this.blended.length)));
        break;
      }
      case BlenderPhase.Blending:
        this.stage.blend(performance.now());
        break;
    }
  }

  /** The game's result: shown once the blender stands still here too. */
  private onResult(frames: number, maxRpm: number): void {
    const { engine } = this.stage;
    if (!engine) return;
    engine.finish(performance.now());
    const names = this.names();
    // The cable doesn't carry the hits: every player shows its own count of them
    const hits = engine.hitCounts;
    const result: BlendResult = {
      ranking: rankSeats(hits).map((seat) => ({ name: names[seat], berry: this.blended[seat], hits: hits[seat] })),
      maxRpm,
      frames,
      pokeblock: calculatePokeblock(this.blended, maxRpm),
    };
    this.timer = setTimeout(() => this.result.set(result), frameTime(engine.speed / 32));
  }

  private names(): string[] {
    return [this.gameName(), ...this.players.map(({ index }) => TRAINERS[index].name)];
  }
}
