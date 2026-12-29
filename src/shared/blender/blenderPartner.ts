import { Observable, Subject } from 'rxjs';
import {
  blockCommands,
  BlockReceiver,
  command,
  encodeText,
  isLinkPlayer,
  LINK_PLAYER_SIZE,
  LINKCMD,
  LinkTrainer,
  LP,
  ownLinkPlayer,
  read16,
  REQUEST,
  TRAINER_CARD_SIZE,
  trainerCard,
  VERSION,
  write16,
} from '../gameLink';
import { decodeText } from '../trade/pkmnFile';
import { BERRIES, Berry } from './berries';
import {
  BlenderEvent,
  BlenderPhase,
  BlenderPlayer,
  BlenderScore,
  BlenderStopReason,
} from './blenderPlayer';

/** A simulated player's side of the cable. */
export interface BlenderLink {
  send(commands: number[][]): void;
  /** Both sides closed the link: the game may open a new one. */
  closed(): void;
}

const LINKTYPE_BLENDER = 0x4411;
// Our answer to "blend another berry?" and the leader's decision, behind SEND_PACKET
const YES = 0x7779;
const DECISION = { CONTINUE: 0x2222, STOP: 0x1111 };
const HELD_A = 0x0001;

// Block sizes by request type
const BLOCK_SIZES = [200, 200, TRAINER_CARD_SIZE, 220, 40];
const BERRY_BLOCK_SIZE = 40;
const RESULT_BLOCK_SIZE = 40;
const BERRY_NAME = 2; // the BlenderBerry's name, 7 bytes with its end
const BERRY_FLAVORS = 9;
const BERRY_SMOOTHNESS = 14;
const ENIGMA_BERRY = 175;

// The game's saving goes through this many standbys, the same in Ruby, Sapphire and Emerald: two
// before the first sector it writes, one before each of the four others, one before it signs the
// last of them, one at the end
const SAVE_STANDBYS = 8;

/**
 * Another player of a link Berry Blender, as Ruby, Sapphire and Emerald expect them. The game
 * leads (seat 0), so all this side does is answer: the game waits for nearly every answer without a
 * timeout, and one it didn't ask for ends a later wait too early.
 */
export class BlenderPartner implements BlenderPlayer {
  private readonly events = new Subject<BlenderEvent>();
  readonly events$: Observable<BlenderEvent> = this.events.asObservable();

  private currentPhase = BlenderPhase.AwaitGame;
  private open = false;
  private blocks = new BlockReceiver();
  // The game waits in a standby for the end of our intro
  private standbyHeld = false;
  private answered = false;
  private again = false;
  private saveStandbys = 0;
  // The arrow steps the game has made: its first BLENDER_SEND_KEYS goes out before the first one
  private gameFrame = 0;

  /** This player's place in the link. */
  seat = 1;

  constructor(
    private readonly link: BlenderLink,
    private readonly trainer: LinkTrainer,
    public berry: Berry,
  ) {}

  get phase(): BlenderPhase {
    return this.currentPhase;
  }

  introFinished(): void {
    if (this.phase !== BlenderPhase.Intro) return;
    this.enter(BlenderPhase.AwaitStart);
    if (!this.standbyHeld) return;
    this.standbyHeld = false;
    this.link.send([command(LINKCMD.READY_EXIT_STANDBY)]);
  }

  press(): void {
    if (this.phase !== BlenderPhase.Blending) return;
    this.link.send([command(LINKCMD.BLENDER_SEND_KEYS, HELD_A, BlenderScore.Best)]);
  }

  /** The game opened its link and waits for its player to confirm. */
  linkOpening(): void {
    if (!this.open) this.enter(BlenderPhase.Linkup);
  }

  /** The game is linked, for the first time or anew. */
  linkOpened(): void {
    this.reset();
    this.open = true;
    this.enter(BlenderPhase.Linkup);
  }

  linkClosed(): void {
    this.reset();
    this.enter(BlenderPhase.AwaitGame);
  }

  /** The game's commands of one data packet. */
  receive(commands: number[][]): void {
    const frame = this.gameFrame;
    for (const words of commands) {
      // Closed by one of the commands before, or by a listener to its events
      if (!this.open) return;
      this.gameCommand(words);
    }
    if (this.phase !== BlenderPhase.Blending) return;
    if (this.gameFrame !== frame) this.events.next({ type: 'clock', gameFrame: this.gameFrame });
  }

  private reset(): void {
    this.open = false;
    this.blocks = new BlockReceiver();
    this.standbyHeld = false;
  }

  /** The event comes right before the phase it leads to. A listener may end the link on it. */
  private enter(phase: BlenderPhase, event?: BlenderEvent): void {
    const from = this.currentPhase;
    if (from === phase) return;
    if (event) this.events.next(event);
    if (this.currentPhase !== from) return;
    this.currentPhase = phase;
    this.events.next({ type: 'phase', phase });
  }

  private gameCommand(words: number[]): void {
    switch (words[0]) {
      case LINKCMD.SEND_LINK_TYPE:
        this.linkType(words[1]);
        break;
      case LINKCMD.SEND_BLOCK_REQ:
        this.blockRequest(words[1]);
        break;
      case LINKCMD.INIT_BLOCK:
      case LINKCMD.CONT_BLOCK: {
        const block = this.blocks.receive(words);
        if (block) this.block(block);
        break;
      }
      case LINKCMD.READY_EXIT_STANDBY:
        this.standby();
        break;
      case LINKCMD.BLENDER_SEND_KEYS:
        this.gameKeys(words[2]);
        break;
      case LINKCMD.SEND_PACKET:
        this.prompt(words);
        break;
      case LINKCMD.READY_CLOSE_LINK:
        this.link.send([command(LINKCMD.READY_CLOSE_LINK)]);
        this.linkClosed();
        this.link.closed();
        break;
    }
  }

  // Every player answers with its link player. Another link type than the game's makes it report
  // different selections and close the link.
  private linkType(linkType: number): void {
    this.sendBlock(ownLinkPlayer(VERSION.EMERALD, LINKTYPE_BLENDER, this.trainer), LINK_PLAYER_SIZE);
    if (linkType !== LINKTYPE_BLENDER) this.events.next({ type: 'otherRoom' });
  }

  private blockRequest(type: number): void {
    const size = BLOCK_SIZES[type] ?? BLOCK_SIZES[0];
    switch (type) {
      case REQUEST.SIZE_100:
        this.sendBlock(trainerCard(VERSION.EMERALD, this.trainer), size);
        // The last step of the link-up
        if (this.phase === BlenderPhase.Linkup) this.enter(BlenderPhase.ChooseBerry);
        break;
      case REQUEST.SIZE_40:
        this.sendBlock(berryBlock(this.berry), size);
        // However many standbys the saving before it took
        if (this.phase === BlenderPhase.ChooseBerry || this.phase === BlenderPhase.Saving) {
          this.enter(BlenderPhase.AwaitBerries);
        }
        break;
      default:
        this.sendBlock(new Uint8Array(size), size);
    }
  }

  private block(data: Uint8Array): void {
    switch (this.phase) {
      case BlenderPhase.Linkup:
        if (!isLinkPlayer(data)) return;
        this.events.next({
          type: 'opponent',
          name: decodeText(data.subarray(LP + 0x08, LP + 0x10)),
        });
        break;
      case BlenderPhase.AwaitBerries:
        if (data.length !== BERRY_BLOCK_SIZE) return;
        this.enter(BlenderPhase.Intro, { type: 'gameBerry', berry: readBerry(data) });
        break;
      case BlenderPhase.Blending: {
        if (data.length !== RESULT_BLOCK_SIZE) return;
        this.answered = false;
        const frames = read16(data, 0) + read16(data, 2) * 0x10000;
        this.enter(BlenderPhase.Results, { type: 'result', frames, maxRpm: read16(data, 4) });
        break;
      }
    }
  }

  // One READY_EXIT_STANDBY for each of the game's: one more would open its next standby early
  private standby(): void {
    if (this.phase === BlenderPhase.Intro) {
      this.standbyHeld = true;
      return;
    }
    this.link.send([command(LINKCMD.READY_EXIT_STANDBY)]);
    if (this.phase !== BlenderPhase.Saving) return;
    if (++this.saveStandbys === SAVE_STANDBYS && this.again) this.enter(BlenderPhase.ChooseBerry);
  }

  // Sent every frame while the game blends, in Emerald also while its blender slows down at the end
  private gameKeys(score: number): void {
    if (this.phase === BlenderPhase.AwaitStart) {
      this.gameFrame = 0;
      this.enter(BlenderPhase.Blending);
    } else if (this.phase === BlenderPhase.Blending) {
      this.gameFrame++;
    }
    if (this.phase !== BlenderPhase.Blending) return;
    if (score === BlenderScore.Best || score === BlenderScore.Good || score === BlenderScore.Miss) {
      this.events.next({ type: 'score', score, gameFrame: this.gameFrame });
    }
  }

  // First comes the answer of the game's player to "blend another berry?". Ours is always yes and follows it, so that
  // one decides. Then comes the leader's decision, two or three times.
  private prompt([, response, reason]: number[]): void {
    if (this.phase !== BlenderPhase.Results) return;
    if (response !== DECISION.CONTINUE && response !== DECISION.STOP) {
      if (!this.answered) this.link.send([command(LINKCMD.SEND_PACKET, YES)]);
      this.answered = true;
      return;
    }
    this.saveStandbys = 0;
    this.again = response === DECISION.CONTINUE;
    this.enter(
      BlenderPhase.Saving,
      this.again
        ? { type: 'decision', again: true }
        : {
            type: 'decision',
            again: false,
            reason: reason in BlenderStopReason ? reason : BlenderStopReason.No,
          },
    );
  }

  private sendBlock(data: Uint8Array, size: number): void {
    this.link.send(blockCommands(data, size, this.seat));
  }
}

function berryBlock(berry: Berry): Uint8Array {
  const block = new Uint8Array(BERRY_BLOCK_SIZE);
  write16(block, 0, berry.itemId);
  block.set(encodeText(berry.name, BERRY_FLAVORS - BERRY_NAME), BERRY_NAME);
  block.set(berry.flavors, BERRY_FLAVORS);
  block[BERRY_SMOOTHNESS] = berry.smoothness;
  return block;
}

/** The game's berry with the values it sent: each side blends with those, not with its own table. */
function readBerry(data: Uint8Array): Berry {
  const itemId = read16(data, 0);
  const known = BERRIES.find((berry) => berry.itemId === itemId);
  return {
    // The Enigma Berry is the only one that isn't in the table
    itemId: known?.itemId ?? ENIGMA_BERRY,
    name: decodeText(data.subarray(BERRY_NAME, BERRY_FLAVORS)) || known?.name || 'ENIGMA',
    flavors: Array.from(data.subarray(BERRY_FLAVORS, BERRY_SMOOTHNESS)),
    smoothness: data[BERRY_SMOOTHNESS],
  };
}
