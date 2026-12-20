export const STAGE_WIDTH = 12;

// Named colors of the terminal, which follow its theme, light or dark; each is a format of styleText of node:util.
export type StageColor =
  | 'cyanBright'
  | 'gray'
  | 'green'
  | 'greenBright'
  | 'magentaBright'
  | 'redBright'
  | 'whiteBright'
  | 'yellow'
  | 'yellowBright';

export type StageCell = {
  // One glyph that takes one cell.
  glyph: string;
  // null for the color of the text of the terminal.
  color: StageColor | null;
};

// Every glyph of a frame and of a spark is one cell wide in every locale: its East Asian Width is neutral or narrow,
// never ambiguous or wide, and it is no emoji. So the length of a frame is its width, and a clip by length holds.
export type Animation = {
  name: string;
  // Each frame holds one glyph per cell of the stage; a blank cell is free for a spark.
  frames: string[];
  // How many ticks each frame stands.
  frameTicks: number;
  colors: Record<string, StageColor>;
};

const BLANK_GLYPH = ' ';
const BLANK_FRAME = BLANK_GLYPH.repeat(STAGE_WIDTH);

// The frames of a sprite that crosses the stage from its left edge to its right one, one cell a frame, in the looks
// given in turn; the last frame is blank.
const buildCrossingFrames = (spriteLooks: string[]): string[] =>
{
  const spriteLength = Math.max(...spriteLooks.map((look) => look.length));

  return Array.from({ length: STAGE_WIDTH + spriteLength }, (_, step) =>
  {
    const look = spriteLooks[step % spriteLooks.length] ?? '';
    const lane = `${BLANK_FRAME}${look.padStart(spriteLength, BLANK_GLYPH)}${BLANK_FRAME}`;
    const start = STAGE_WIDTH + spriteLength - 1 - step;

    return lane.slice(start, start + STAGE_WIDTH);
  });
};

const face: Animation = {
  name: 'face',
  frames: [
    '\\(◕‿◕)/     ',
    '-(◕‿◕)-     ',
    '/(◕‿◕)\\     ',
    '-(◕‿◕)-     ',
    '\\(◕‿◕)/     ',
    '-(◕‿◕)-     ',
    '/(◕‿◕)\\     ',
    '-(-‿-)-     ',
  ],
  frameTicks: 3,
  colors: {
    '\\': 'yellow',
    '/': 'yellow',
    '-': 'yellow',
    '(': 'yellowBright',
    ')': 'yellowBright',
    '◕': 'cyanBright',
    '‿': 'redBright',
  },
};

const rattlesnake: Animation = {
  name: 'rattlesnake',
  frames: buildCrossingFrames(['⁖~∿~∿ö>', '⁘∿~∿~ö>', '⁖~∿~∿ö≻', '⁘∿~∿~ö>']),
  frameTicks: 2,
  colors: {
    '⁖': 'yellowBright',
    '⁘': 'yellowBright',
    '~': 'greenBright',
    '∿': 'greenBright',
    'ö': 'green',
    '>': 'redBright',
    '≻': 'redBright',
  },
};

const bell: Animation = {
  name: 'bell',
  frames: [
    '     ♫      ',
    '    (♫)     ',
    '   ( ♫ )    ',
    '  (  ♫  )   ',
    ' (   ♫   )  ',
    '(    ♫    ) ',
  ],
  frameTicks: 2,
  colors: {
    '♫': 'magentaBright',
    '(': 'cyanBright',
    ')': 'cyanBright',
  },
};

const COMET_PAUSE_FRAME_COUNT = 24;

const comet: Animation = {
  name: 'comet',
  frames: [
    ...buildCrossingFrames(['∙-=✦']),
    ...Array.from({ length: COMET_PAUSE_FRAME_COUNT }, () => BLANK_FRAME),
  ],
  frameTicks: 1,
  colors: {
    '∙': 'gray',
    '-': 'yellow',
    '=': 'yellowBright',
    '✦': 'whiteBright',
  },
};

export const animations: Animation[] = [face, rattlesnake, bell, comet];

// The glyphs a spark shows over its life, one a tick.
const SPARK_GLYPHS = ['∙', '⋆', '✧', '✦', '✧', '⋆', '∙'];
const sparkColors: StageColor[] = ['yellowBright', 'magentaBright', 'cyanBright', 'whiteBright'];
// A blank cell lights a spark at most once in its period, a count of ticks of its own between these bounds.
const SPARK_PERIOD_MIN_TICKS = 10;
const SPARK_PERIOD_SPREAD_TICKS = 14;
const SPARK_CHANCE = 0.5;

const SEED_RANGE = 0x1_0000_0000;

// A value from 0 up to 1, the same for the same three integers and scattered across them by the finalizer of
// MurmurHash3, so that cells side by side light their sparks apart.
const scatterToUnit = (seedBits: number, position: number, round: number): number =>
{
  const joined = seedBits ^ Math.imul(position + 1, 0x9E3779B1) ^ Math.imul(round + 1, 0x7FEB352D);
  const stirred = Math.imul(joined ^ (joined >>> 16), 0x85EBCA6B);
  const settled = Math.imul(stirred ^ (stirred >>> 13), 0xC2B2AE35);

  return ((settled ^ (settled >>> 16)) >>> 0) / SEED_RANGE;
};

const blankCell: StageCell = { glyph: BLANK_GLYPH, color: null };

const drawSparkCell = (params: {
  position: number;
  tick: number;
  seedBits: number;
}): StageCell =>
{
  const period = SPARK_PERIOD_MIN_TICKS
    + Math.floor(scatterToUnit(params.seedBits, params.position, 0) * SPARK_PERIOD_SPREAD_TICKS);
  const shiftedTick = params.tick + Math.floor(scatterToUnit(params.seedBits, params.position, 1) * period);
  const round = Math.floor(shiftedTick / period);
  const glyph = SPARK_GLYPHS[shiftedTick % period];

  if (glyph === undefined || scatterToUnit(params.seedBits, params.position, 2 + round * 2) >= SPARK_CHANCE)
  {
    return blankCell;
  }

  const colorIndex = Math.floor(scatterToUnit(params.seedBits, params.position, 3 + round * 2) * sparkColors.length);

  return { glyph: glyph, color: sparkColors[colorIndex] ?? null };
};

// The cells of the stage at a tick: the frame of the animation, and on each of its blank cells a spark or nothing,
// as the seed, a value from 0 up to 1, and the tick decide. The same inputs draw the same cells.
export const drawStage = (params: {
  animation: Animation;
  tick: number;
  seed: number;
}): StageCell[] =>
{
  const frameIndex = Math.floor(params.tick / params.animation.frameTicks) % params.animation.frames.length;
  const frame = params.animation.frames[frameIndex];

  if (frame === undefined)
  {
    throw new Error(`The animation ${params.animation.name} holds no frame.`);
  }

  const seedBits = Math.floor(params.seed * SEED_RANGE);

  return Array.from(frame, (glyph, position) =>
  {
    if (glyph === BLANK_GLYPH)
    {
      return drawSparkCell({ position: position, tick: params.tick, seedBits: seedBits });
    }

    return { glyph: glyph, color: params.animation.colors[glyph] ?? null };
  });
};

// One animation of the registry for a seed from 0 up to 1, each as likely as the others.
export const pickAnimation = (seed: number): Animation =>
{
  const animation = animations[Math.floor(seed * animations.length)];

  if (animation === undefined)
  {
    throw new Error(`The seed ${seed} of an animation is not a value from 0 up to 1.`);
  }

  return animation;
};
