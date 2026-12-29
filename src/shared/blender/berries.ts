/** A berry as the blender uses it: the flavors and the smoothness decide the Pokéblock. */
export interface Berry {
  itemId: number;
  /** As the game sends it, without " BERRY". */
  name: string;
  /** Spicy, dry, sweet, bitter, sour. */
  flavors: readonly number[];
  smoothness: number;
}

const berry = (itemId: number, name: string, flavors: number[], smoothness: number): Berry =>
  ({ itemId, name, flavors, smoothness });

/** The games' berries, the same in Ruby, Sapphire and Emerald. Without Enigma: its values come from the save file. */
export const BERRIES: readonly Berry[] = [
  berry(133, 'CHERI', [10, 0, 0, 0, 0], 25),
  berry(134, 'CHESTO', [0, 10, 0, 0, 0], 25),
  berry(135, 'PECHA', [0, 0, 10, 0, 0], 25),
  berry(136, 'RAWST', [0, 0, 0, 10, 0], 25),
  berry(137, 'ASPEAR', [0, 0, 0, 0, 10], 25),
  berry(138, 'LEPPA', [10, 0, 10, 10, 10], 20),
  berry(139, 'ORAN', [10, 10, 10, 10, 10], 20),
  berry(140, 'PERSIM', [10, 10, 10, 10, 10], 20),
  berry(141, 'LUM', [10, 10, 10, 10, 10], 20),
  berry(142, 'SITRUS', [10, 10, 10, 10, 10], 20),
  berry(143, 'FIGY', [10, 0, 0, 0, 0], 25),
  berry(144, 'WIKI', [0, 10, 0, 0, 0], 25),
  berry(145, 'MAGO', [0, 0, 10, 0, 0], 25),
  berry(146, 'AGUAV', [0, 0, 0, 10, 0], 25),
  berry(147, 'IAPAPA', [0, 0, 0, 0, 10], 25),
  berry(148, 'RAZZ', [10, 10, 0, 0, 0], 20),
  berry(149, 'BLUK', [0, 10, 10, 0, 0], 20),
  berry(150, 'NANAB', [0, 0, 10, 10, 0], 20),
  berry(151, 'WEPEAR', [0, 0, 0, 10, 10], 20),
  berry(152, 'PINAP', [10, 0, 0, 0, 10], 20),
  berry(153, 'POMEG', [10, 0, 10, 10, 0], 20),
  berry(154, 'KELPSY', [0, 10, 0, 10, 10], 20),
  berry(155, 'QUALOT', [10, 0, 10, 0, 10], 20),
  berry(156, 'HONDEW', [10, 10, 0, 10, 0], 20),
  berry(157, 'GREPA', [0, 10, 10, 0, 10], 20),
  berry(158, 'TAMATO', [20, 10, 0, 0, 0], 30),
  berry(159, 'CORNN', [0, 20, 10, 0, 0], 30),
  berry(160, 'MAGOST', [0, 0, 20, 10, 0], 30),
  berry(161, 'RABUTA', [0, 0, 0, 20, 10], 30),
  berry(162, 'NOMEL', [10, 0, 0, 0, 20], 30),
  berry(163, 'SPELON', [40, 10, 0, 0, 0], 70),
  berry(164, 'PAMTRE', [0, 40, 10, 0, 0], 70),
  berry(165, 'WATMEL', [0, 0, 40, 10, 0], 70),
  berry(166, 'DURIN', [0, 0, 0, 40, 10], 70),
  berry(167, 'BELUE', [10, 0, 0, 0, 40], 70),
  berry(168, 'LIECHI', [40, 0, 40, 0, 10], 80),
  berry(169, 'GANLON', [0, 40, 0, 40, 0], 80),
  berry(170, 'SALAC', [0, 0, 40, 0, 40], 80),
  berry(171, 'PETAYA', [40, 0, 0, 40, 0], 80),
  berry(172, 'APICOT', [0, 40, 0, 0, 40], 80),
  berry(173, 'LANSAT', [10, 10, 10, 10, 10], 30),
  berry(174, 'STARF', [10, 10, 10, 10, 10], 30),
];
