// What the games' cable commands and the blocks they carry look like, for the simulated players

export const LINKCMD = {
  SEND_LINK_TYPE: 0x2222, READY_EXIT_STANDBY: 0x2FFE, SEND_PACKET: 0x2FFF, BLENDER_SEND_KEYS: 0x4444,
  READY_CLOSE_LINK: 0x5FFF, CONT_BLOCK: 0x8888, INIT_BLOCK: 0xBBBB, SEND_HELD_KEYS: 0xCAFE, SEND_BLOCK_REQ: 0xCCCC,
};
export const REQUEST = {SIZE_200: 1, SIZE_100: 2, SIZE_220: 3, SIZE_40: 4};
export const VERSION = {EMERALD: 3, FIRE_RED: 4, LEAF_GREEN: 5};

export const CMD_WORDS = 8;
const BLOCK_CHUNK = 14;
const MAX_BLOCK = 256;

export const LINK_PLAYER_SIZE = 60;
export const LP = 16;             // the LinkPlayer inside its block, between the magic strings
export const TRAINER_CARD_SIZE = 100;

const MAGIC = Array.from('GameFreak inc.', c => c.charCodeAt(0));
const NAME_LENGTH = 8;            // with its end

/** The trainer a simulated player is. The name: up to seven letters, all capitals. */
export interface LinkTrainer {
  name: string;
  id: number;
}
export const CELIO: LinkTrainer = {name: 'CELIO', id: 11111};

const LANGUAGE_ENGLISH = 2;
// LinkPlayer progress flags, all set: the National Dex (0x0F), without which the game sends no
// Eggs or Pokémon from outside its regional Pokédex, and the story progress checked across
// the regions (0xF0)
const PROGRESS = 0x11;

/** Capital letters in the games' character set, filled up with its end mark. */
export function encodeText(text: string, length: number): Uint8Array {
  const bytes = new Uint8Array(length).fill(0xFF);
  bytes.set(Array.from(text, c => 0xBB + c.charCodeAt(0) - 65).slice(0, length - 1));
  return bytes;
}

export function command(...words: number[]): number[] {
  return Array.from({length: CMD_WORDS}, (_, i) => words[i] ?? 0);
}

// INIT_BLOCK with the size and the sender's seat, then the data seven words at a time
export function blockCommands(data: Uint8Array, size: number, seat: number): number[][] {
  const commands = [command(LINKCMD.INIT_BLOCK, size, 0x80 + seat)];
  for (let pos = 0; pos < size; pos += BLOCK_CHUNK) {
    const words = [LINKCMD.CONT_BLOCK];
    for (let at = pos; at < pos + BLOCK_CHUNK; at += 2) {
      words.push((at < size ? data[at] : 0) | (at + 1 < size ? data[at + 1] << 8 : 0));
    }
    commands.push(words);
  }
  return commands;
}

/** Puts one player's blocks back together. */
export class BlockReceiver {
  private received: {size: number, pos: number, data: Uint8Array} | null = null;

  /** Takes an INIT_BLOCK or CONT_BLOCK. Returns the block with its last command. */
  receive(words: number[]): Uint8Array | null {
    if (words[0] === LINKCMD.INIT_BLOCK) {
      this.received = words[1] > 0 && words[1] <= MAX_BLOCK
        ? {size: words[1], pos: 0, data: new Uint8Array(words[1] + BLOCK_CHUNK)} : null;
      return null;
    }
    const received = this.received;
    if (!received) return null;
    for (let i = 1; i < CMD_WORDS; i++) {
      received.data[received.pos++] = words[i] & 0xFF;
      received.data[received.pos++] = words[i] >> 8;
    }
    if (received.pos < received.size) return null;
    this.received = null;
    return received.data.slice(0, received.size);
  }
}

export function ownLinkPlayer(version: number, linkType: number, trainer = CELIO): Uint8Array {
  const block = new Uint8Array(LINK_PLAYER_SIZE);
  block.set(MAGIC, 0);
  block.set(MAGIC, LP + 28);
  write16(block, LP, 0x4000 | version);
  write16(block, LP + 0x02, 0x8000);
  write16(block, LP + 0x04, trainer.id);
  block.set(encodeText(trainer.name, NAME_LENGTH), LP + 0x08);
  block[LP + 0x10] = PROGRESS;
  block[LP + 0x12] = PROGRESS;
  write16(block, LP + 0x14, linkType);
  write16(block, LP + 0x1A, LANGUAGE_ENGLISH);
  return block;
}

export function trainerCard(version: number, trainer = CELIO): Uint8Array {
  const card = new Uint8Array(TRAINER_CARD_SIZE);
  card[0x02] = 1;               // has a Pokédex
  write16(card, 0x0E, trainer.id);
  card.set(encodeText(trainer.name, NAME_LENGTH), 0x30);
  card[0x38] = version;
  return card;
}

export function isLinkPlayer(data: Uint8Array): boolean {
  return data.length >= LINK_PLAYER_SIZE && MAGIC.every((c, i) => data[i] === c && data[LP + 28 + i] === c);
}

export function read16(data: Uint8Array, at: number): number {
  return data[at] | (data[at + 1] << 8);
}

export function write16(data: Uint8Array, at: number, value: number) {
  data[at] = value & 0xFF;
  data[at + 1] = (value >> 8) & 0xFF;
}
