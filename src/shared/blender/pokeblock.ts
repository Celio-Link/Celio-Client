import { Berry } from './berries';

/** In the games' order, which is also the order of the pictures in assets/blender/pokeblocks.png. */
export enum PokeblockColor {
  Red = 'RED',
  Blue = 'BLUE',
  Pink = 'PINK',
  Green = 'GREEN',
  Yellow = 'YELLOW',
  Purple = 'PURPLE',
  Indigo = 'INDIGO',
  Brown = 'BROWN',
  LiteBlue = 'LITEBLUE',
  Olive = 'OLIVE',
  Gray = 'GRAY',
  Black = 'BLACK',
  White = 'WHITE',
  Gold = 'GOLD',
}

/** The flavors in the order of a berry's and a Pokéblock's. */
export const FLAVORS = ['SPICY', 'DRY', 'SWEET', 'BITTER', 'SOUR'] as const;

export interface Pokeblock {
  color: PokeblockColor;
  /** Null for a black one: every console rolls its own three flavors, so nobody knows the game's. */
  flavors: number[] | null;
  level: number;
  feel: number;
}

const ONE_FLAVOR = [
  PokeblockColor.Red, PokeblockColor.Blue, PokeblockColor.Pink, PokeblockColor.Green, PokeblockColor.Yellow,
];
// By the stronger flavor
const TWO_FLAVORS = [
  PokeblockColor.Purple, PokeblockColor.Indigo, PokeblockColor.Brown, PokeblockColor.LiteBlue, PokeblockColor.Olive,
];
// A black Pokéblock's three flavors
const BLACK_LEVEL = 2;
const MAX_VALUE = 255;
const MAX_SHOWN_FEEL = 99;

/** The Pokéblock of these berries, as the games calculate it. maxRpm is the game's own measurement, x 100. */
export function calculatePokeblock(berries: readonly Berry[], maxRpm: number): Pokeblock {
  const sums = FLAVORS.map((_, flavor) => berries.reduce((sum, berry) => sum + berry.flavors[flavor], 0));
  // Each flavor is weakened by the next one
  const differences = sums.map((sum, flavor) => sum - sums[(flavor + 1) % sums.length]);
  const negatives = differences.filter((difference) => difference < 0).length;
  const multiplier = Math.trunc(maxRpm / 333) + 100;
  const flavors = differences.map((difference) => {
    const tenths = Math.trunc((Math.max(0, difference - negatives) * multiplier) / 10);
    return Math.trunc(tenths / 10) + (tenths % 10 > 4 ? 1 : 0);
  });

  const color = colorOf(flavors, negatives, berries);
  const smoothness = berries.reduce((sum, berry) => sum + berry.smoothness, 0);
  const feel = Math.max(0, Math.trunc(smoothness / berries.length) - berries.length);
  const black = color === PokeblockColor.Black;
  const capped = flavors.map((flavor) => Math.min(MAX_VALUE, flavor));
  return {
    color,
    flavors: black ? null : capped,
    level: black ? BLACK_LEVEL : Math.max(...capped),
    feel: Math.min(MAX_SHOWN_FEEL, feel),
  };
}

function colorOf(flavors: readonly number[], negatives: number, berries: readonly Berry[]): PokeblockColor {
  const present = flavors.filter((flavor) => flavor > 0).length;
  if (!present || negatives > 3 || haveSameBerries(berries)) return PokeblockColor.Black;
  if (present > 3) return PokeblockColor.White;
  if (present === 3) return PokeblockColor.Gray;
  const strongest = Math.max(...flavors);
  if (strongest > 50) return PokeblockColor.Gold;
  return (present === 1 ? ONE_FLAVOR : TWO_FLAVORS)[flavors.indexOf(strongest)];
}

function haveSameBerries(berries: readonly Berry[]): boolean {
  return new Set(berries.map((berry) => berry.itemId)).size < berries.length;
}
