/** The games' blender graphics (assets/blender), and how the Game Boy Advance puts them on its screen. */

export const SCREEN_WIDTH = 240;
export const SCREEN_HEIGHT = 160;

const ASSETS = 'assets/blender/';
/** The spinning center is a disc in the middle of the screen. */
const DISC = 96;
const DISC_LEFT = SCREEN_WIDTH / 2 - DISC / 2;
const DISC_TOP = SCREEN_HEIGHT / 2 - DISC / 2;
/** The housing's map wraps around, which shows at the edges while the screen shakes. */
const MAP = 256;

/** Pictures in sprites.png. */
export const ARROW_FRAME = { width: 32, height: 32, y: 0 };
export const NUMBER_FRAME = { width: 32, height: 32, y: 32 };
const START_PICTURE = { x: 0, y: 64, width: 64, height: 32 };
const SYMBOLS = { x: 64, y: 64, size: 16 };
const PARTICLES = { x: 64, y: 80, size: 8 };
const PROGRESS_CELLS = { y: 96, width: 8, height: 16 };
const DIGITS = { y: 112, size: 8 };

export const BERRY_SIZE = 48;
/** Berries in a row of berries.png, which starts with this item. */
export const BERRY_COLUMNS = 8;
export const BERRY_ROWS = 6;
export const FIRST_BERRY = 133;

const NAME_WIDTH = 56;
const NAME_HEIGHT = 16;
/** The size at which one pixel of the font is one pixel of the game's screen. */
const NAME_FONT = '15px Gen3';
const NAME_BASELINE = 13;

/** The games' text colors, each with its shadow. */
export enum NameColor {
  Gray,
  Red,
}
const TEXT_COLORS: Record<NameColor, [text: string, shadow: string]> = {
  [NameColor.Gray]: ['#626262', '#d5d5cd'],
  [NameColor.Red]: ['#e60808', '#ffbd73'],
};

function loadImage(name: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = ASSETS + name;
  return image.decode().then(() => image);
}

function createContext(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d', { willReadFrequently: true })!;
}

export class BlenderGraphics {
  /** The center as the page turns it: a layer of its own, in the screen's size. */
  private readonly centerLayer = createContext(SCREEN_WIDTH, SCREEN_HEIGHT);
  private readonly centerPixels = new ImageData(SCREEN_WIDTH, SCREEN_HEIGHT);
  private readonly centerTexture: Uint32Array;
  private readonly names = new Map<string, HTMLCanvasElement>();

  private constructor(
    private readonly housing: HTMLImageElement,
    private readonly sprites: HTMLImageElement,
    private readonly berries: HTMLImageElement,
    center: HTMLImageElement,
  ) {
    const texture = createContext(DISC, DISC);
    texture.drawImage(center, 0, 0);
    this.centerTexture = new Uint32Array(texture.getImageData(0, 0, DISC, DISC).data.buffer);
  }

  static async load(): Promise<BlenderGraphics> {
    const [housing, sprites, berries, center] = await Promise.all([
      loadImage('housing.png'), loadImage('sprites.png'), loadImage('berries.png'), loadImage('center.png'),
      document.fonts.load(NAME_FONT),
    ]);
    return new BlenderGraphics(housing, sprites, berries, center);
  }

  /**
   * The center at an angle, in the hardware's 256 steps and fixed point numbers: that gives the turning disc the
   * games' edges, which a rotated picture on the canvas doesn't have. scale: texture pixels per screen pixel, x 256.
   */
  drawCenter(context: CanvasRenderingContext2D, arrow: number, scale: number, offsetX: number, offsetY: number): void {
    const angle = ((arrow >> 8) * Math.PI) / 128;
    const cos = Math.trunc(Math.cos(angle) * scale);
    const sin = Math.trunc(Math.sin(angle) * scale);
    const pixels = new Uint32Array(this.centerPixels.data.buffer);
    let target = 0;
    for (let y = 0; y < SCREEN_HEIGHT; y++) {
      const dy = y - SCREEN_HEIGHT / 2 - offsetY;
      for (let x = 0; x < SCREEN_WIDTH; x++, target++) {
        const dx = x - SCREEN_WIDTH / 2 - offsetX;
        const u = (((SCREEN_WIDTH / 2) * 256 + cos * dx - sin * dy) >> 8) - DISC_LEFT;
        const v = (((SCREEN_HEIGHT / 2) * 256 + sin * dx + cos * dy) >> 8) - DISC_TOP;
        pixels[target] = u >= 0 && u < DISC && v >= 0 && v < DISC ? this.centerTexture[v * DISC + u] : 0;
      }
    }
    this.centerLayer.putImageData(this.centerPixels, 0, 0);
    context.drawImage(this.centerLayer.canvas, 0, 0);
  }

  drawHousing(context: CanvasRenderingContext2D, x: number, y: number): void {
    for (const left of x > 0 ? [x, x - MAP] : [x]) {
      for (const top of y > 0 ? [y, y - MAP] : [y]) context.drawImage(this.housing, left, top);
    }
  }

  /** pixels: how many of the bar's 64 are filled. */
  drawProgress(context: CanvasRenderingContext2D, pixels: number, x: number, y: number): void {
    const { width, height } = PROGRESS_CELLS;
    for (let cell = 0; cell < 8; cell++) {
      const filled = Math.max(0, Math.min(width, pixels - cell * width));
      context.drawImage(this.sprites, filled * width, PROGRESS_CELLS.y, width, height, x + cell * width, y, width, height);
    }
  }

  drawDigit(context: CanvasRenderingContext2D, digit: number, x: number, y: number): void {
    const { size } = DIGITS;
    context.drawImage(this.sprites, digit * size, DIGITS.y, size, size, x, y, size, size);
  }

  /** An arrow around its center. The picture is the bottom right player's; the others' are flipped. */
  drawArrow(context: CanvasRenderingContext2D, frame: number, x: number, y: number, flipX: boolean, flipY: boolean): void {
    const { width, height } = ARROW_FRAME;
    context.save();
    context.translate(x, y);
    context.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    context.drawImage(this.sprites, frame * width, ARROW_FRAME.y, width, height, -width / 2, -height / 2, width, height);
    context.restore();
  }

  drawNumber(context: CanvasRenderingContext2D, number: number, x: number, y: number): void {
    const { width, height } = NUMBER_FRAME;
    context.drawImage(this.sprites, (number - 1) * width, NUMBER_FRAME.y, width, height, x - width / 2, y - height / 2, width, height);
  }

  drawStart(context: CanvasRenderingContext2D, x: number, y: number): void {
    const { width, height } = START_PICTURE;
    context.drawImage(this.sprites, START_PICTURE.x, START_PICTURE.y, width, height, x - width / 2, y - height / 2, width, height);
  }

  drawSymbol(context: CanvasRenderingContext2D, frame: number, x: number, y: number): void {
    const { size } = SYMBOLS;
    context.drawImage(this.sprites, SYMBOLS.x + frame * size, SYMBOLS.y, size, size, x - size / 2, y - size / 2, size, size);
  }

  drawParticle(context: CanvasRenderingContext2D, frame: number, x: number, y: number): void {
    const { size } = PARTICLES;
    context.drawImage(this.sprites, PARTICLES.x + frame * size, PARTICLES.y, size, size, x - size / 2, y - size / 2, size, size);
  }

  /** turn: clockwise, in 1/256 turns. */
  drawBerry(context: CanvasRenderingContext2D, itemId: number, x: number, y: number, turn: number, scale: number): void {
    const index = itemId - FIRST_BERRY;
    const left = (index % BERRY_COLUMNS) * BERRY_SIZE;
    const top = Math.floor(index / BERRY_COLUMNS) * BERRY_SIZE;
    context.save();
    context.translate(x, y);
    context.rotate((turn * Math.PI) / 128);
    context.scale(scale, scale);
    context.drawImage(this.berries, left, top, BERRY_SIZE, BERRY_SIZE, -BERRY_SIZE / 2, -BERRY_SIZE / 2, BERRY_SIZE, BERRY_SIZE);
    context.restore();
  }

  /** A player's name, centered in its field. */
  drawName(context: CanvasRenderingContext2D, name: string, color: NameColor, x: number, y: number): void {
    const key = `${color} ${name}`;
    let picture = this.names.get(key);
    if (!picture) this.names.set(key, (picture = this.renderName(name, color)));
    context.drawImage(picture, x, y);
  }

  // The browser smooths text: only what it mostly covers becomes a pixel, with the games' shadow right and below
  private renderName(name: string, color: NameColor): HTMLCanvasElement {
    const text = createContext(NAME_WIDTH, NAME_HEIGHT);
    text.font = NAME_FONT;
    text.fillText(name, Math.max(0, Math.floor((NAME_WIDTH - text.measureText(name).width) / 2)), NAME_BASELINE);
    const { data } = text.getImageData(0, 0, NAME_WIDTH, NAME_HEIGHT);
    text.clearRect(0, 0, NAME_WIDTH, NAME_HEIGHT);
    const [textColor, shadowColor] = TEXT_COLORS[color];
    const draw = (fill: string, offsets: readonly [number, number][]) => {
      text.fillStyle = fill;
      for (let i = 0; i < NAME_WIDTH * NAME_HEIGHT; i++) {
        if (data[i * 4 + 3] < 128) continue;
        for (const [dx, dy] of offsets) text.fillRect((i % NAME_WIDTH) + dx, Math.floor(i / NAME_WIDTH) + dy, 1, 1);
      }
    };
    draw(shadowColor, [[1, 0], [0, 1], [1, 1]]);
    draw(textColor, [[0, 0]]);
    return text.canvas;
  }
}
