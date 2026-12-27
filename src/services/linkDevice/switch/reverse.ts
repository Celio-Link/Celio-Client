// The child's side of a cable link, where the other GBA is the parent (player 0), turned into
// a wireless group the Switch joins with this page leading it (RfuLeader). The mirror of
// translator.ts: there the Switch leads and the page is the cable parent.
//
// Cable side (link.c, the page as player 1): the parent's 0x2222 is answered with the
// LinkPlayer of the Switch's player and this side's own link type, its 0xCCCC requests with
// the Switch's blocks (pulled with the leader's 0xA100). Wireless side: the page leads as
// FireRed would. The Switch's game sets the pace: each of its standby rounds is a point in
// the Cable Club's flow where both GBAs send 0x2FFE (standby) or 0x5FFF (close the link), or
// where the parent has opened a new link. This side sends its own as the Switch gets there
// and answers the Switch once the parent's has come.

import { Activity, CABLE_PACKET_MS, CMD_WORDS, KeyQueue, KeyRuns, LinkCmd, sizeFromCount, sizeFromRequest } from './translator';
import { RfuLeader, Words } from './leader';
import { StepFollower } from './steps';
import { le16, put16 } from './bytes';

const LP_SIZE = 60;
const LP_VERSION = 16;
const LP_ID = 16 + 0x18;
const LP_LINK_TYPE = 16 + 0x14;
const LP_PROGRESS = 16 + 0x10;
const BATTLE_LP_SIZE = 28;

enum LinkType {
  TradeRoom = 0x1133,
  RoomAgain = 0x1111,
  TradeMenu = 0x1122,
  TradeScene = 0x1144,
  Single = 0x2233,
  Double = 0x2244,
  Battle = 0x2211,
}

const ACTIVITY_LINK_TYPE: Record<number, LinkType> = {
  [Activity.Trade]: LinkType.TradeRoom,
  [Activity.BattleSingle]: LinkType.Single,
  [Activity.BattleDouble]: LinkType.Double,
};

enum Menu {
  Start = 0xccdd,
  BothCancel = 0xeebb,
}

const SAVE_STANDBYS = 3;
// After a trade the Switch runs one standby round more than a GBA. The page answers it and
// waits these frames, while the Switch clears its receive state for the menu, before party
// requests and blocks go out; without that round by the deadline they go out anyway.
const AFTER_EXTRA_FRAMES = 30;
const EXTRA_ROUND_DEADLINE = 360;
// Trade-menu commands to the Switch go as three fragments, not two. The board treats a
// two-fragment CONFIRM_FINISH from the leader as a GBA's trade and then holds and replays
// the leader's next block itself, which is meant for a GBA and garbles the page's party.
// The Switch reads only the command words, so the size makes no difference to it.
const MENU_BLOCK_SIZE = 20;
const MENU_BLOCK_SENT = 36;
const VERSION_EMERALD = 3;
const PROGRESS_CLEARED = 0x11;
// LinkPlayer progress flags: Emerald sets 0x10 once its player is Champion, FireRed and
// LeafGreen once the Sevii Islands story allows linking with Hoenn. Emerald's cable club
// refuses a FireRed/LeafGreen partner unless both are set.
const PROGRESS_LINK_HOENN = 0x10;
// A GBA parent sends its LinkPlayer with its 0x2222; a parent that waits for ours first
// (this page as the parent, for another Switch) gets it after this long.
const LP_WAIT_MS = 20 * CABLE_PACKET_MS;
// The Switch refuses a block request while its own block is still going out. Like the
// FireRed leader, the next request waits this many frames after the Switch's last block,
// and is asked again (in the page's own frame, never as an extra one) if the Switch has
// not started its answer after the second count.
const REQUEST_GAP_FRAMES = 15;
const REREQUEST_FRAMES = 60;
const REREQUESTS = 3;
const KEY_EMPTY = 0x11;
const KEY_READY = 0x16;
const KEY_EXIT = 0x17;
const KEY_RATE_WINDOW = 40;
const MAGIC = Array.from('GameFreak inc.', (c) => c.charCodeAt(0));
/** "CELIO" in the game's charset, for the group's name until the other player is known. */
const PLACEHOLDER_NAME = Uint8Array.of(0xbd, 0xbf, 0xc6, 0xc3, 0xc9, 0xff, 0, 0);

/** What the Switch's next standby round stands for on the cable. */
enum Next {
  Local,
  Standby,
  Close,
  Reopen,
  Extra,
}

/** Why the other GBA's cable club refuses the Switch's game. */
export enum Refusal {
  EmeraldNotChampion = 'emerald-not-champion',
  SwitchNotSevii = 'switch-not-sevii',
}

const isLinkPlayer = (b: Uint8Array) => b.length >= LP_SIZE && MAGIC.every((c, i) => b[i] === c && b[44 + i] === c);
const cmd = (c0: number, c1 = 0, c2 = 0): Words => [c0, c1, c2, 0, 0, 0, 0, 0];
const hex = (v: number) => (v & 0xffff).toString(16).padStart(4, '0');

export interface ReverseTranslatorOptions {
  /** an RfuLeader on the board's host port */
  leader: RfuLeader;
  /** the group to lead, which the other player must choose too */
  activity?: Activity;
  log?: (message: string) => void;
  packetMs?: number;
}

export class ReverseTranslator {
  private readonly leader: RfuLeader;
  private readonly activity: Activity;
  private readonly log: (message: string) => void;
  /** the cable's pace: one nextCommand() per packet */
  private readonly packetMs: number;
  bypassNationally = false;

  /** 60 bytes, from the Switch's player exchange */
  private switchLP: Uint8Array | null = null;
  /** 60 bytes, the other GBA's */
  parentLP: Uint8Array | null = null;
  /** 28 bytes, at a battle's start */
  private switchBattleLP: Uint8Array | null = null;
  private leaderLPSent = false;
  private leaderBattleLPSent = false;
  /** the block type the leader asked the Switch for */
  private pull: number | null = null;
  /** the parent's 0xCCCC waiting for the Switch's block */
  private cableRequest: number | null = null;
  /** requests that wait for the Switch's first round */
  private heldRequests: number[] = [];
  private s1Done = false;
  /** the other GBA's link type when it chose another room */
  otherChoice: number | null = null;
  /** why the other GBA refuses the Switch's game, if it does */
  refused: Refusal | null = null;
  /** the other GBA's latest LinkPlayer, refused or not */
  private parentSeen: Uint8Array | null = null;
  /** this side's LinkPlayer waits for the other GBA's */
  private lpPending = false;
  private lpWait = 0;
  /** the Switch waits in the group for the player exchange */
  private exchangeDue = false;
  /** the other GBA's first LinkPlayer, before the Switch's */
  private parentEarly: Uint8Array | null = null;
  /**
   * The other GBA sends its LinkPlayer only after this side's, which a GBA never does (it sends its own with
   * its 0x2222) but the page's simulated partner does: the Switch's exchange then starts without it.
   */
  private parentWaits = false;
  /** leader frame of the Switch's last whole block */
  private switchBlockAt = -Infinity;
  /** leader frame the request in this.pull went out, 0 not yet */
  private requestAt = 0;
  private rerequests = 0;

  // The Cable Club's flow as this side sees it.
  private linkType: LinkType;
  private next = Next.Local;
  private saveStandbys = 0;
  /** the parent's START or BOTH_CANCEL in the trade menu */
  private menuOutcome: Menu | null = null;
  /** the menu reopening after a trade is next */
  private afterTrade = false;
  /** leader frame from which the Switch gets blocks again */
  private quietUntil = 0;
  /** leader frame by which the Switch's extra round is due */
  private extraDeadline = 0;
  /** requests and blocks for the Switch, waiting for it */
  private deferred: (() => void)[] = [];
  private inBattle = false;
  private ended = false;

  // Pairing.
  /** counts of the Switch's 0x6600 rounds, waiting */
  private switchRounds: number[] = [];
  /** the Switch resends a round until answered */
  private lastRound = -1;
  /** sent here, awaiting the parent's */
  private step: { kind: number; done: () => void } | null = null;
  /** the parent's 0x2FFE / 0x5FFF, not yet matched */
  private parentSyncs: number[] = [];
  /** a reopened link's LinkPlayer exchange completed */
  private reopenToken = false;
  /** the Switch's battle LinkPlayer, its close not yet started */
  private battlePending = false;
  /** the Switch's 0x5F00, its close not yet started */
  private exitPending = false;
  private switchCloseCount = 0;

  // Cable session.
  private expectParentLP = false;
  private rxSize = 0;
  private rxPos = 0;
  private readonly rxBuf = new Uint8Array(512);
  private cq: Words[] = [];
  /** the parent's link is open: commands can go */
  private live = false;
  /** commands for the parent while its link is closed */
  private held: Words[] = [];
  private keysToParent = false;
  private keysToSwitch = false;
  /** a reopened room: keys go to the Switch once it reports its own */
  private keysAwaitSwitch = false;
  /** the Switch's reports, replayed at the cable's pace */
  private readonly switchKeys = new KeyRuns();
  private readonly steps = new StepFollower((code) => this.switchKeys.push(code));
  private readonly parentKeys = new KeyQueue();
  private keyStep = 1.5;
  private keyPushes = 0;
  private keyPops = 0;

  /** the Switch's player is known */
  onReady: (() => void) | null = null;
  /** (linkType) the other GBA chose another room */
  onOtherChoice: ((linkType: number) => void) | null = null;
  /** (reason) the other GBA cannot trade with the Switch's game */
  onRefused: ((reason: Refusal | null) => void) | null = null;

  constructor({ leader, activity = Activity.Trade, log = () => {}, packetMs = CABLE_PACKET_MS }: ReverseTranslatorOptions) {
    this.leader = leader;
    this.activity = activity;
    this.log = log;
    this.packetMs = packetMs;
    this.linkType = ACTIVITY_LINK_TYPE[activity];

    leader.onJoined = () => this.switchJoined();
    leader.onCommand = (words) => this.switchCommand(words);
    leader.onBlock = (count, data) => this.switchBlock(count, data);
    leader.keySource = () => (this.keysToSwitch ? this.parentKeys.pop() : null);
    leader.onTick = () => this.releaseDeferred();
  }

  // Ready once the Switch waits in the group ("Awaiting other members!"), where it waits for
  // as long as a person takes. Its player exchange starts only when the other GBA's player
  // comes: a Switch left waiting partway through the exchange gives up.
  get ready(): boolean { return this.leader.linked; }
  get battle(): boolean { return this.activity !== Activity.Trade; }

  /** The group the Switch joins, named for the other player once known. */
  openGroup(): void {
    const name = this.parentLP ? this.parentLP.slice(24, 32) : PLACEHOLDER_NAME;
    const trainerId = this.parentLP ? le16(this.parentLP, 20) : 0;
    // Shown as FireRed so the Switch joins without its checks for other versions.
    const compatibility = 2 | (1 << 7) | (1 << 8) | (1 << 9) | (4 << 10);
    this.leader.open(RfuLeader.buildBeacon({ activity: this.activity, name, trainerId, compatibility }));
  }

  // ---- the Switch (wireless child)

  private switchJoined(): void {
    this.log('the Switch is in the group: ready for the other GBA');
    this.exchangeDue = true;
    this.maybeStartExchange();
  }

  private maybeStartExchange(): void {
    if (!this.exchangeDue || !(this.parentEarly || this.parentLP || this.parentWaits)) return;
    this.exchangeDue = false;
    this.log(this.parentEarly || this.parentLP
      ? 'the other GBA\'s player is here: exchanging players with the Switch'
      : 'the other GBA waits for this side\'s player: exchanging players with the Switch first');
    this.leader.playerIds();
    this.pull = 0;
    this.leader.request(0);
  }

  private switchCommand(words: Words): void {
    const op = words[0] & 0xff00;
    if (op === 0x6600) {
      if (words[1] === 0xffff || words[1] === this.lastRound) return;   // 0xFFFF: the board answered it
      this.lastRound = words[1];
      this.switchRounds.push(words[1]);
      this.pair();
    } else if (op === 0x5f00) {
      if (this.exitPending || this.ended) return;
      this.switchCloseCount = words[1];
      this.exitPending = true;
      this.pair();
    } else if (op === 0xbe00) {
      if (this.keysAwaitSwitch) {
        this.keysAwaitSwitch = false;
        this.parentKeys.clear();
        this.keysToSwitch = true;
      }
      const code = words[1] & 0xff;
      this.steps.report(code, words[1] >> 8);
      if (this.keysToParent) this.keyPushes++;
    }
  }

  private switchBlock(count: number, data: Uint8Array): void {
    this.switchBlockAt = this.leader.ticks;
    this.requestAt = 0;
    if (this.pull === 0 && isLinkPlayer(data)) {
      this.pull = null;
      if (!this.switchLP) {
        this.switchLP = data.slice(0, LP_SIZE);
        this.log('the Switch player is known');
        this.onReady?.();
      }
      if (this.parentEarly) {
        const early = this.parentEarly;
        this.parentEarly = null;
        this.parentBlock(early);
      }
      // A parent waiting for this side's LinkPlayer gets it now, and answers with its own for the Switch
      if (this.parentWaits && this.lpPending) this.sendOwnLP();
      this.maybeLeaderLP();
      return;
    }
    if (!this.inBattle && count === Math.ceil(BATTLE_LP_SIZE / 12) && data[1] === 0x40 && data[0] >= 1 && data[0] <= 5) {
      this.switchBattleLP = data.slice(0, BATTLE_LP_SIZE);
      this.leaderBattleLPSent = false;
      this.log(`the Switch started the battle from spot ${data[0x18]}`);
      this.sendLeaderBattleLP();
      this.battlePending = true;
      this.pair();
      return;
    }
    if (this.pull !== null && this.cableRequest === this.pull) {
      const size = sizeFromRequest(this.pull);
      this.log(`the Switch answered request ${this.pull}`);
      this.pull = null;
      this.cableRequest = null;
      this.cablePushBlock(data.subarray(0, size), size);
      return;
    }
    const size = this.inBattle ? count * 12 : sizeFromCount(count);
    if (this.inBattle) this.log(`the Switch's battle block of ${size} bytes received`);
    this.cablePushBlock(data.subarray(0, size), size);
  }

  /** The leader's LinkPlayer: the other GBA's, once it is known. */
  private maybeLeaderLP(): void {
    const parent = this.parentLP;
    if (this.leaderLPSent || !this.switchLP || !parent) return;
    this.leaderLPSent = true;
    const block = new Uint8Array(200);
    block.set(this.forSwitch(parent));
    block.fill(0, LP_LINK_TYPE, LP_LINK_TYPE + 4);
    this.leader.sendBlock(block);
    this.log('players exchanged both ways');
  }

  // The other GBA as the Switch sees it: Ruby and Sapphire as an Emerald that has
  // finished the game (FireRed checks nothing more for Emerald), the others as they are.
  // Over wireless the Switch's game checks no Sevii Islands progress, so the bypass
  // changes nothing here.
  private forSwitch(lp: Uint8Array): Uint8Array {
    const out = lp.slice(0, LP_SIZE);
    if (out[LP_VERSION] === 1 || out[LP_VERSION] === 2) {
      put16(out, LP_VERSION, 0x4000 | VERSION_EMERALD);
      out[LP_PROGRESS] = PROGRESS_CLEARED;
      out[LP_PROGRESS + 1] = 0;
      out[LP_PROGRESS + 2] = PROGRESS_CLEARED;
    }
    return out;
  }

  // The Switch's player as the other GBA sees it: as itself, a FireRed or LeafGreen, with
  // this side's link type.
  private forParent(switchLP: Uint8Array): Uint8Array {
    const out = switchLP.slice(0, LP_SIZE);
    put16(out, LP_LINK_TYPE, this.linkType);
    out[LP_LINK_TYPE + 2] = 0; out[LP_LINK_TYPE + 3] = 0;
    // In the Colosseum the id is the spot each player stands on.
    if (this.linkType === LinkType.Battle && this.switchBattleLP) out[LP_ID] = this.switchBattleLP[0x18];
    else if (this.battle) out[LP_ID] = this.parentSeen ? this.parentSeen[LP_ID] ^ 1 : 1;
    // With the bypass on, an Emerald parent whose player is Champion gets the Switch
    // player with the Sevii Islands story done; any other gets the Switch player as another
    // Emerald, whose trades it does not check (and draws as one).
    if (this.bypassNationally && !this.battle && this.parentSeen?.[LP_VERSION] === VERSION_EMERALD) {
      if (this.parentSeen[LP_PROGRESS] & PROGRESS_LINK_HOENN) {
        out[LP_PROGRESS] = PROGRESS_CLEARED;
        out[LP_PROGRESS + 2] = PROGRESS_CLEARED;
      } else {
        put16(out, LP_VERSION, 0x4000 | VERSION_EMERALD);
      }
    }
    return out;
  }

  /** Why the other GBA's cable club will refuse the Switch's game, or null. */
  private refusal(lp: Uint8Array, switchLP: Uint8Array): Refusal | null {
    if (this.battle || this.bypassNationally || lp[LP_VERSION] !== VERSION_EMERALD) return null;
    if (!(lp[LP_PROGRESS] & PROGRESS_LINK_HOENN)) return Refusal.EmeraldNotChampion;
    if (!(switchLP[LP_PROGRESS] & PROGRESS_LINK_HOENN)) return Refusal.SwitchNotSevii;
    return null;
  }

  private sendLeaderBattleLP(): void {
    if (this.leaderBattleLPSent || !this.parentLP) return;
    this.leaderBattleLPSent = true;
    const lp = this.forSwitch(this.parentLP);
    const out = lp.slice(16, 16 + BATTLE_LP_SIZE);
    put16(out, 0x14, LinkType.Battle);
    out[0x16] = 0; out[0x17] = 0;
    out[0x18] = this.switchBattleLP ? this.switchBattleLP[0x18] ^ 1 : 0;
    this.leader.sendBlock(out);
  }

  // ---- pairing the Switch's rounds with the parent's

  private pair(): void {
    for (;;) {
      if (!this.step && !this.startStep()) return;
      if (!this.step) continue;
      const got = this.parentSyncs.shift();
      if (got === undefined) return;
      const step = this.step;
      this.step = null;
      if (got !== step.kind) this.log(`the other GBA sent ${hex(got)} where this side sent ${hex(step.kind)}`);
      step.done();
    }
  }

  /** Starts the next step from the Switch's side: false when there is none yet. */
  private startStep(): boolean {
    if (this.ended) return false;
    if (this.exitPending) {
      // The Switch's exit key, still on its way to the cable, goes first: the other GBA
      // leaves the room only on that key, and the close ends the keys.
      if (this.switchKeys.runs.some((run) => run.code === KEY_EXIT || run.code === KEY_READY)) return false;
      this.exitPending = false;
      return this.send(LinkCmd.ReadyCloseLink, () => {
        this.log('both left the room');
        this.ended = true;
        this.leader.closeLink(this.switchCloseCount);
      });
    }
    if (this.battlePending) {
      this.battlePending = false;
      return this.send(LinkCmd.ReadyCloseLink, () => {
        this.log('both started the battle');
        this.closed(LinkType.Battle);
        this.inBattle = true;
        this.next = Next.Reopen;
      });
    }
    if (!this.switchRounds.length) return false;
    const count = this.switchRounds[0];
    switch (this.next) {
      case Next.Local:
        // Its first round follows the player exchange; the cable has none there.
        if (!this.leaderLPSent) return false;
        this.s1Done = true;
        this.answerSwitch(count, 'after the player exchange');
        this.next = Next.Standby;
        for (const type of this.heldRequests.splice(0)) this.requestFromSwitch(type);
        return true;
      case Next.Reopen:
        if (!this.reopenToken) return false;
        this.reopenToken = false;
        this.answerSwitch(count, 'the other GBA has linked again');
        this.next = Next.Close;
        if (this.afterTrade) {
          this.afterTrade = false;
          this.next = Next.Extra;
          this.quietUntil = Infinity;
          this.extraDeadline = this.leader.ticks + EXTRA_ROUND_DEADLINE;
        }
        return true;
      case Next.Extra:
        this.answerSwitch(count, 'the Switch\'s extra round after a trade');
        this.endExtra();
        return true;
    }
    // A standby or a close: the parent's own, if it came first, decides which.
    const guess = this.next === Next.Standby ? LinkCmd.ReadyExitStandby : LinkCmd.ReadyCloseLink;
    const kind = this.parentSyncs[0] ?? guess;
    return this.send(kind, () => {
      if (kind === LinkCmd.ReadyExitStandby) {
        this.answerSwitch(count, 'standby on both');
        this.afterStandby();
      } else {
        this.answerSwitch(count, 'the link closes');
        this.afterClose();
      }
    });
  }

  /** Sends this side's 0x2FFE or 0x5FFF; done() runs once the parent's has come. */
  private send(kind: number, done: () => void): boolean {
    this.cablePush(cmd(kind));
    if (kind === LinkCmd.ReadyCloseLink) {
      // Blocks from here on wait for the next link.
      this.live = false;
      this.keysToParent = false;
      this.keysToSwitch = false;
      this.keysAwaitSwitch = false;
    }
    this.step = { kind, done };
    return true;
  }

  private answerSwitch(count: number, why: string): void {
    this.switchRounds.shift();
    this.leader.standby(count);
    this.log(`standby round ${count}: ${why}`);
  }

  private afterStandby(): void {
    if (this.linkType === LinkType.TradeScene) {
      // The save after a trade: three standbys, then the close back to the menu.
      this.next = ++this.saveStandbys < SAVE_STANDBYS ? Next.Standby : Next.Close;
      return;
    }
    // Into the room: keys until the next close. The other GBA may have walked in first;
    // its idle reports from before the Switch arrived are dropped, as it cannot move
    // until the Switch's keys come.
    this.next = Next.Close;
    this.parentKeys.clear();
    this.steps.reset();
    this.keysToParent = true;
    this.keysToSwitch = true;
  }

  /** A close for the next part of the flow: the link type of the link the parent opens next. */
  private afterClose(): void {
    switch (this.linkType) {
      case LinkType.TradeMenu:
        if (this.menuOutcome === Menu.Start) {
          // Into the trade scene: its link comes without a round of the Switch's.
          this.closed(LinkType.TradeScene);
          this.saveStandbys = 0;
          this.next = Next.Standby;
          return;
        }
        this.closed(this.menuOutcome === Menu.BothCancel ? LinkType.RoomAgain : LinkType.TradeMenu);
        break;
      case LinkType.TradeScene:
        this.closed(LinkType.TradeMenu);
        this.afterTrade = true;
        break;
      case LinkType.Battle:
        this.inBattle = false;
        this.closed(ACTIVITY_LINK_TYPE[this.activity]);
        break;
      default:
        this.closed(LinkType.TradeMenu);
        break;
    }
    this.next = Next.Reopen;
  }

  private closed(nextLinkType: LinkType): void {
    this.live = false;
    this.linkType = nextLinkType;
    this.menuOutcome = null;
    this.reopenToken = false;
  }

  private requestFromSwitch(type: number): void {
    this.pull = type;
    this.cableRequest = type;
    this.rerequests = 0;
    this.quietUntil = Math.max(this.quietUntil, this.switchBlockAt + REQUEST_GAP_FRAMES);
    this.toSwitch(() => { this.leader.request(type); this.requestAt = this.leader.ticks; });
  }

  /** A request the Switch has not started to answer is asked again. */
  private repeatRequest(): void {
    if (this.pull === null || !this.requestAt || this.leader.ticks - this.requestAt < REREQUEST_FRAMES) return;
    if (this.leader.recv && !this.leader.recv.done) return;
    if (this.rerequests >= REREQUESTS) { this.requestAt = 0; return; }
    this.rerequests++;
    this.requestAt = this.leader.ticks;
    this.leader.request(this.pull);
    this.log(`the Switch has not answered request ${this.pull}: asking again`);
  }

  /** Requests and blocks for the Switch, in order; held through the quiet after a trade. */
  private toSwitch(send: () => void): void {
    if (this.leader.ticks < this.quietUntil || this.deferred.length) this.deferred.push(send);
    else send();
  }

  private endExtra(): void {
    this.next = Next.Close;
    this.quietUntil = this.leader.ticks + AFTER_EXTRA_FRAMES;
  }

  private releaseDeferred(): void {
    this.repeatRequest();
    if (this.next === Next.Extra && this.leader.ticks >= this.extraDeadline) {
      this.log('no extra round from the Switch after the trade: going on');
      this.endExtra();
    }
    if (!this.deferred.length || this.leader.ticks < this.quietUntil) return;
    for (const send of this.deferred.splice(0)) send();
  }

  // ---- the parent (cable)

  // A command for the parent. Held while its link is closed (from this side's close until
  // the next link's LinkPlayers), sent once it is open again.
  private cablePush(words: Words): void {
    if (this.live) this.cq.push(words);
    else this.held.push(words);
  }

  /** A block to the parent: INIT_BLOCK, then CONT_BLOCK chunks of seven words. */
  private cablePushBlock(data: Uint8Array, size: number): void {
    this.cablePush(cmd(LinkCmd.InitBlock, size, 1 + 128));
    for (let pos = 0; pos < size; pos += (CMD_WORDS - 1) * 2) {
      const words: Words = [LinkCmd.ContBlock];
      for (let i = 0; i < CMD_WORDS - 1; i++) {
        const at = pos + i * 2;
        words.push((at < size ? data[at] ?? 0 : 0) | ((at + 1 < size ? data[at + 1] ?? 0 : 0) << 8));
      }
      this.cablePush(words);
    }
  }

  /** A fresh cable link: the parent opened it (again). */
  cableReset(): void {
    this.expectParentLP = false;
    this.rxSize = 0;
    this.cq = [];
    this.live = false;
    this.keysToParent = false;
    this.parentWaits = false;
  }

  gameCommand(words: Words): void {
    switch (words[0]) {
      case LinkCmd.SendLinkType:
        this.linkUp();
        break;
      case LinkCmd.InitBlock:
        this.rxSize = words[1] <= this.rxBuf.length ? words[1] : 0;
        this.rxPos = 0;
        break;
      case LinkCmd.ContBlock:
        if (!this.rxSize) break;
        for (let i = 0; i < CMD_WORDS - 1; i++) put16(this.rxBuf, this.rxPos + i * 2, words[1 + i]);
        this.rxPos += (CMD_WORDS - 1) * 2;
        if (this.rxPos >= this.rxSize) {
          const size = this.rxSize;
          this.rxSize = 0;
          this.parentBlock(this.rxBuf.slice(0, size));
        }
        break;
      case LinkCmd.SendBlockReq:
        // The other GBA asks for the Switch's trainer card right after the LinkPlayers
        // and finishes its link-up ("Please enter") only with it. The Switch has it
        // ready once it has walked to its room, after its first round.
        if (!this.s1Done) this.heldRequests.push(words[1]);
        else this.requestFromSwitch(words[1]);
        break;
      case LinkCmd.ReadyExitStandby:
      case LinkCmd.ReadyCloseLink:
        if (words[0] === LinkCmd.ReadyCloseLink) { this.keysToParent = false; this.keysToSwitch = false; this.keysAwaitSwitch = false; }
        if ((this.otherChoice !== null || this.refused) && !this.parentLP) {
          // The other GBA ends a link-up it refused: answered here.
          if (words[0] === LinkCmd.ReadyCloseLink) this.cablePush(cmd(LinkCmd.ReadyCloseLink));
          break;
        }
        this.parentSyncs.push(words[0]);
        this.pair();
        break;
      case LinkCmd.SendHeldKeys:
        this.parentKeys.push(words[1] & 0xff);
        break;
    }
  }

  /** The parent's 0x2222: everyone sends a LinkPlayer with their own link type. */
  private linkUp(): void {
    this.expectParentLP = true;
    // The Switch's player comes once the other GBA's has started its exchange.
    if (!this.switchLP) { this.lpPending = true; this.lpWait = 0; return; }
    // On the first link the other GBA's LinkPlayer decides how the Switch's is shown.
    // A GBA parent sends its own with the 0x2222 and waits well past this delay.
    if (!this.parentLP) { this.lpPending = true; this.lpWait = 0; return; }
    this.sendOwnLP();
  }

  private sendOwnLP(): void {
    if (!this.switchLP) return;
    this.lpPending = false;
    this.live = true;
    this.cablePushBlock(this.forParent(this.switchLP), LP_SIZE);
    this.cq.push(...this.held.splice(0));
  }

  private parentBlock(data: Uint8Array): void {
    if (this.expectParentLP && isLinkPlayer(data)) {
      // Its checks need the Switch's player, which its arrival lets the Switch send.
      if (!this.switchLP) {
        this.parentEarly = data.slice(0, LP_SIZE);
        this.maybeStartExchange();
        return;
      }
      this.expectParentLP = false;
      const type = le16(data, LP_LINK_TYPE);
      this.parentSeen = data.slice(0, LP_SIZE);
      if (this.lpPending) this.sendOwnLP();
      if (!this.parentLP && type !== this.linkType) {
        // The other GBA says the link partners made different selections.
        this.otherChoice = type;
        this.log(`the other GBA chose link type ${hex(type)}, this side ${hex(this.linkType)}`);
        this.onOtherChoice?.(type);
        return;
      }
      this.otherChoice = null;
      const refusal = this.parentLP ? null : this.refusal(data, this.switchLP);
      if (refusal !== this.refused) {
        this.refused = refusal;
        this.onRefused?.(refusal);
      }
      if (refusal) {
        // Its game says so and closes the link. The Switch is not let in: its
        // wireless link is dropped before it gets the other player.
        this.log(refusal === Refusal.EmeraldNotChampion
          ? 'Emerald trades with FireRed and LeafGreen only after its player is Champion'
          : 'Emerald trades with the Switch\'s game only after it has finished the Sevii Islands story');
        this.leader.close();
        return;
      }
      if (!this.parentLP) this.parentLP = data.slice(0, LP_SIZE);
      this.log(`the other GBA's player is in (version ${hex(le16(data, LP_VERSION))}, link type ${hex(type)})`);
      if (!this.leaderLPSent) this.maybeLeaderLP();
      else if (this.linkType !== LinkType.TradeScene) {
        // A reopened link: the Switch's round waiting for it can pass, and in a room
        // the keys go on.
        this.reopenToken = true;
        if (this.linkType !== LinkType.Battle && this.linkType !== LinkType.TradeMenu) {
          this.steps.reset();
          this.keysToParent = true;
          // Keys reach the Switch once it reports its own: after a battle it may
          // still be saving, and every key frame then waits in its 20-slot receive
          // queue until it overflows and the link is lost.
          this.keysToSwitch = false;
          this.keysAwaitSwitch = true;
        }
      }
      this.pair();
      return;
    }
    // The parent's own answer to its request, or its trade-menu and battle blocks.
    if (data.length === 20 && this.linkType === LinkType.TradeMenu) {
      const command = le16(data, 0);
      if (command === Menu.Start || command === Menu.BothCancel) this.menuOutcome = command;
    }
    const request = this.cableRequest;
    const size = request !== null ? sizeFromRequest(request) : data.length;
    const block = new Uint8Array(size === MENU_BLOCK_SIZE && !this.inBattle ? MENU_BLOCK_SENT : size);
    block.set(data.subarray(0, size));
    if (this.inBattle) this.log(`sending a battle block of ${size} bytes`);
    this.toSwitch(() => this.leader.sendBlock(block));
  }

  /** The next command for the parent, or null for none this packet. */
  nextCommand(): Words | null {
    if (this.lpPending && ++this.lpWait >= Math.round(LP_WAIT_MS / this.packetMs)) {
      if (this.switchLP) this.sendOwnLP();
      else if (!this.parentWaits) {
        // No LinkPlayer came with the 0x2222: the Switch's player goes first, then the other GBA's comes
        this.parentWaits = true;
        this.maybeStartExchange();
      }
    }
    const queued = this.cq.shift();
    if (queued) return queued;
    if (!this.keysToParent) return null;
    if (++this.keyPops >= KEY_RATE_WINDOW) {
      this.keyStep = Math.min(3, Math.max(1, this.keyPushes / this.keyPops));
      this.keyPushes = this.keyPops = 0;
    }
    const key = cmd(LinkCmd.SendHeldKeys, this.switchKeys.pop(this.keyStep) ?? KEY_EMPTY);
    if (this.exitPending && !this.step) this.pair();
    return key;
  }
}
