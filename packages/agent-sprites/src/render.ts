import { act } from './actions.ts';
import { pirate } from './pirate.ts';
import { resolveSprite, type SpriteRecipe } from './recipe.ts';
import { seaCreature } from './sea.ts';

export const fps = 60;
export const frames = 2 * fps;
export const size = 64;
export const poses = [
  'idle',
  'listen',
  'think',
  'work',
  'wait',
  'success',
  'error',
  'sleep',
] as const;
export type Pose = (typeof poses)[number];
export type Blend = Record<Pose, number>;
export function blend(pose: Pose, previous?: Blend, amount = 1): Blend {
  const next: Blend = {
    idle: 0,
    listen: 0,
    think: 0,
    work: 0,
    wait: 0,
    success: 0,
    error: 0,
    sleep: 0,
  };
  next[pose] = 1;
  if (previous && amount < 1)
    for (const key of poses)
      next[key] = previous[key] * (1 - amount) + next[key] * amount;
  return next;
}
const inks = '.kindswhrpPuvVLaAbctGoyYfFTeBRmC';
const ramps = {
  Pink: 'hrpP',
  Coral: 'foFT',
  Gold: 'oyYe',
  Mint: 'ctGC',
  Sky: 'aAbC',
  Lilac: 'uvVL',
  Berry: 'Bhrp',
  Frost: 'ndsw',
  Ink: 'inds',
};
export const palette = [
  '',
  '151126',
  '2b213f',
  '493e67',
  '756996',
  'b2afcf',
  'fff9ed',
  'a32d63',
  'e94c80',
  'ff83aa',
  'ffbdc8',
  '543394',
  '8853dc',
  'ba8aff',
  'e0c3ff',
  '235598',
  '428bed',
  '69ceff',
  '126468',
  '19b79b',
  '69ffb5',
  'c7632e',
  'ffae30',
  'ffe572',
  'ba5147',
  'ff8254',
  'ffbf88',
  'ffe3b5',
  '5f3042',
  '8b484c',
  'd67a59',
  'b2fff0',
].map((c) => c && `#${c}`);
export function swatch(color: SpriteRecipe['color']) {
  return palette[inks.indexOf(ramps[color][2]!)]!;
}

function canvas(color: SpriteRecipe['color']) {
  const pixels = new Uint8Array(size * size);
  const ramp = ramps[color];
  function box(x: number, y: number, c: string, w = 1, h = 1) {
    const dye = '1234'.indexOf(c);
    const index = inks.indexOf(dye < 0 ? c : ramp[dye]!);
    if (index < 0) throw Error(`Unknown pixel ${c}`);
    const left = Math.max(0, Math.round(x));
    const right = Math.min(size, Math.round(x + w));
    if (left >= right) return;
    const bottom = Math.min(size, Math.round(y + h));
    for (let j = Math.max(0, Math.round(y)); j < bottom; j++)
      pixels.fill(index, j * size + left, j * size + right);
  }
  function stamp(x: number, y: number, rows: string, scale = 1) {
    let j = y;
    for (const row of rows.split('/')) {
      for (let i = 0; i < row.length; i++)
        if (row[i] !== '.') box(x + i * scale, j, row[i]!, scale, scale);
      j += scale;
    }
  }
  function line(
    x: number,
    y: number,
    u: number,
    v: number,
    c: string,
    width = 1,
  ) {
    const n = Math.max(
      1,
      Math.ceil(Math.max(Math.abs(x - u), Math.abs(y - v))),
    );
    for (let i = 0; i <= n; i++)
      box(
        x + ((u - x) * i) / n - Math.floor(width / 2),
        y + ((v - y) * i) / n - Math.floor(width / 2),
        c,
        width,
        width,
      );
  }
  function tile(x: number, y: number, w: number, h: number, c: string) {
    box(x - 1, y - 1, 'k', w + 2, h + 2);
    box(x, y, c, w, h);
  }
  function star(x: number, y: number, c = 'Y') {
    box(x - 2, y, c, 5);
    box(x, y - 2, c, 1, 5);
    box(x, y, 'w');
  }
  return { box, line, stamp, star, tile, pixels };
}
export type Drawing = ReturnType<typeof canvas>;
export type Actor = ReturnType<typeof resolveSprite>;
function motion(actor: Actor, b: Blend, t: number) {
  const phase = t / frames;
  const wave = (speed = 1, offset = 0) =>
    Math.sin(Math.PI * 2 * (phase * speed + offset));
  const { listen, think, work, wait, success, error, sleep } = b;
  const bob = wave(1, (actor.seed % 11) / 11);
  const x =
    32 + Math.round(listen * 2 - think * 2 + error * wave(6) * 2 - work * 2);
  const y = Math.max(
    actor.body === 'Pirate'
      ? 27
      : actor.body === 'Inky' || actor.body === 'Volt'
        ? 23
        : 25,
    29 +
      Math.round(
        bob * (actor.body === 'Volt' ? 3 : 1.5) +
          work * (actor.role === 'Gardener' ? wave() * 3 : wave(3)) -
          success * (2 + Math.abs(wave()) * 3) +
          sleep * 3,
      ),
  );
  const blink = sleep > 0.5 || (phase >= 0.75 && phase < 0.81);
  const gaze = Math.round(think * 2 + listen * 2 + wait * wave() * 2);
  return { ...b, phase, wave, x, y, blink, gaze };
}
export type Motion = ReturnType<typeof motion>;
function effects({ box, stamp, star }: Drawing, m: Motion) {
  if (m.wait > 0.35 || m.think > 0.35) {
    for (let i = 0; i < 3; i++)
      box(
        49 + i * 5,
        5 + 2 * m.wave(2, i / 3),
        m.wait > 0.35 ? 'Y' : 'C',
        3,
        3,
      );
  }
  if (m.listen > 0.4)
    for (let i = 0; i < 3; i++)
      box(51 + i * 4, 10, 'G', 2, 5 + 3 * m.wave(3, i / 3));
  if (m.sleep > 0.4) stamp(52, 3 + m.wave(), 'wwww/..w./.w../wwww', 2);
  if (m.error > 0.4) stamp(55, 3, 'rr/rr/rr/rr/../ww', 2);
  if (m.success > 0.35)
    for (let i = 0; i < 6; i++)
      star(
        i % 2 ? 58 : 5,
        4 + ((i * 9 + m.phase * 36) % 36),
        i % 3 ? 'Y' : 'G',
      );
}
export function frame(
  recipe: SpriteRecipe,
  pose: Pose | Blend = 'idle',
  tick = 0,
) {
  const actor = resolveSprite(recipe);
  const g = canvas(actor.color);
  const t = Number.isFinite(tick)
    ? ((Math.floor(tick) % frames) + frames) % frames
    : 0;
  const m = motion(actor, typeof pose === 'string' ? blend(pose) : pose, t);
  if (actor.body === 'Inky' || actor.body === 'Volt' || actor.body === 'Claws')
    seaCreature(g, actor, m);
  else pirate(g, actor, m);
  act(g, actor, m);
  effects(g, m);
  return g.pixels;
}
