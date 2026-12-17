import { arcade } from './arcade.ts';
import { figure } from './figure.ts';
import { gear } from './gear.ts';
import { pirate } from './pirate.ts';
import { character, type SpriteRecipe } from './recipe.ts';

export const fps = 24;
export const frames = 48;
export const size = 32;
export type Pose = 'idle' | 'walk' | 'work';
export type Character = ReturnType<typeof character>;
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

function canvas(s: Character) {
  const pixels = new Uint8Array(size * size);
  const layer = new Uint8Array(pixels.length);
  const skin =
    s.body === 'Human'
      ? { light: 'mTew', tan: 'RmTe', deep: 'BRmT' }[s.skin]
      : s.body === 'Robot'
        ? 'ndsw'
        : ramps[s.color];
  const aliases = '12345678XJZQ';
  const dyes = ramps[s.color] + ramps[s.cloth] + skin;
  const map = new Map([...inks].map((c, i) => [c, i]));
  for (const [i, c] of [...dyes].entries())
    map.set(aliases[i]!, inks.indexOf(c));
  function box(x: number, y: number, c: string, w = 1, h = 1) {
    const i = map.get(c);
    if (i === undefined) throw Error(`Unknown pixel ${c}`);
    x = Math.round(x);
    y = Math.round(y);
    for (let v = Math.max(y, 0); v < Math.min(y + h, size); v++)
      for (let u = Math.max(x, 0); u < Math.min(x + w, size); u++)
        layer[v * size + u] = i;
  }
  function stamp(x: number, y: number, rows: string) {
    let j = 0;
    for (const row of rows.split('/')) {
      for (const [i, c] of [...row].entries())
        if (c !== '.') box(x + i, y + j, c);
      j++;
    }
  }
  function line(x: number, y: number, u: number, v: number, c: string, w = 1) {
    const n = Math.max(Math.abs(u - x), Math.abs(v - y), 1);
    for (let i = 0; i <= n; i++)
      box(x + ((u - x) * i) / n, y + ((v - y) * i) / n, c, w, w);
  }
  function flush(edge = true) {
    for (let i = 0; i < layer.length; i++) {
      const pixel = layer[i];
      if (!pixel) continue;
      if (edge) {
        if (i % size && !layer[i - 1]) pixels[i - 1] = 1;
        if (i % size !== size - 1 && !layer[i + 1]) pixels[i + 1] = 1;
        if (i >= size && !layer[i - size]) pixels[i - size] = 1;
        if (i < layer.length - size && !layer[i + size]) pixels[i + size] = 1;
      }
      pixels[i] = pixel;
    }
    layer.fill(0);
  }
  function star(x: number, y: number, c = 'Y', r = 1) {
    box(x - r, y, c, r * 2 + 1);
    box(x, y - r, c, 1, r * 2 + 1);
    box(x, y, 'w');
  }
  return { pixels, stamp, box, line, flush, star };
}
export type Drawing = ReturnType<typeof canvas>;
function motion(s: Character, pose: Pose, t: number) {
  const work = pose === 'work';
  const walk = pose === 'walk';
  const wave = (times = 1, shift = 0) =>
    Math.sin(((t / frames) * times + shift) * Math.PI * 2);
  const round = Math.round;
  const step = walk ? wave(2) : 0;
  const action = work ? wave(2) : 0;
  const float = s.kind === 'Astronaut' || s.kind === 'Hacker';
  let x = 15 + (walk ? round(step * 0.8) : 0);
  let y = walk ? -round(Math.abs(step) * 1.4) : round(wave() * 0.65);
  if (work) {
    if (s.tool === 'broom') x += round(action * 1.5);
    if (['wrench', 'palette', 'pan'].includes(s.tool)) x += round(action);
    if (s.tool === 'keys') y = round(wave(4) * 1.1);
    if (s.tool === 'laptop') y = round(wave(2) * 0.65);
  }
  if (float && !walk) y = round(wave() * (work ? 1.5 : 0.9)) - 1;
  const blink = t === 35 || t === 36;
  return { work, walk, wave, step, action, x, y, t, blink, float, round };
}
export type Motion = ReturnType<typeof motion>;
export function frame(recipe: SpriteRecipe, pose: Pose = 'idle', tick = 0) {
  const s = character(recipe);
  const g = canvas(s);
  const t = Number.isFinite(tick)
    ? ((Math.floor(tick) % frames) + frames) % frames
    : 0;
  const m = motion(s, pose, t);
  if (recipe.body === 'Pirate') {
    pirate(g, recipe, m);
    return g.pixels;
  }
  if (recipe.body === 'Arcade') {
    arcade(g, recipe, m);
    return g.pixels;
  }
  figure(g, s, m);
  gear(g, s, m);
  g.flush(false);
  return g.pixels;
}
