import { describe, expect, it } from 'vitest';
import { BERRIES } from '../../src/shared/blender/berries';
import { calculatePokeblock, PokeblockColor } from '../../src/shared/blender/pokeblock';

const berry = (name: string) => BERRIES.find((berry) => berry.name === name)!;

describe('Pokéblock calculation', () => {
  it.each([
    ['CHERI', 'CHESTO', 5000, [0, 10, 0, 0, 0], PokeblockColor.Blue, 10, 23],
    ['CHERI', 'PECHA', 5000, [9, 0, 9, 0, 0], PokeblockColor.Purple, 9, 23],
    ['RAZZ', 'ORAN', 8000, [0, 11, 0, 0, 0], PokeblockColor.Blue, 11, 18],
    ['LEPPA', 'PECHA', 7000, [11, 0, 11, 0, 0], PokeblockColor.Purple, 11, 20],
    ['SPELON', 'CHERI', 10000, [51, 12, 0, 0, 0], PokeblockColor.Gold, 51, 45],
    ['SPELON', 'PAMTRE', 10000, [0, 49, 10, 0, 0], PokeblockColor.Indigo, 49, 68],
    ['SPELON', 'WATMEL', 8000, [35, 0, 35, 10, 0], PokeblockColor.Gray, 35, 68],
    ['LIECHI', 'GANLON', 12000, [0, 0, 0, 39, 0], PokeblockColor.Green, 39, 78],
    ['BELUE', 'NOMEL', 9000, [24, 0, 0, 0, 50], PokeblockColor.Olive, 50, 48],
  ])('%s + %s at %d', (first, second, maxRpm, flavors, color, level, feel) => {
    expect(calculatePokeblock([berry(first), berry(second)], maxRpm)).toEqual({ color, flavors, level, feel });
  });

  // Feel: the average smoothness less the number of players
  it('blends the berries of three and four players', () => {
    const three = calculatePokeblock([berry('SPELON'), berry('WATMEL'), berry('CHERI')], 6660);
    // Sums 50, 10, 40, 10, 0: less the next 40, -30, 30, 10, -50, two of them negative, times 1.2
    expect(three).toEqual({ color: PokeblockColor.Gray, flavors: [46, 0, 34, 10, 0], level: 46, feel: 52 });
    const four = calculatePokeblock([berry('CHERI'), berry('CHESTO'), berry('PECHA'), berry('SPELON')], 3330);
    // Sums 50, 20, 10, 0, 0: 30, 10, 10, 0, -50, times 1.1: 31.9, 9.9, 9.9
    expect(four).toEqual({ color: PokeblockColor.Gray, flavors: [32, 10, 10, 0, 0], level: 32, feel: 32 });
    const same = calculatePokeblock([berry('CHERI'), berry('CHESTO'), berry('PECHA'), berry('CHERI')], 3330);
    expect(same.color).toBe(PokeblockColor.Black);
  });

  it('makes a black one of the same berry twice, without telling its flavors', () => {
    expect(calculatePokeblock([berry('CHERI'), berry('CHERI')], 5000))
      .toEqual({ color: PokeblockColor.Black, flavors: null, level: 2, feel: 23 });
  });

  it('makes a black one when no flavor is left', () => {
    expect(calculatePokeblock([berry('ORAN'), berry('LUM')], 9000).color).toBe(PokeblockColor.Black);
  });
});
