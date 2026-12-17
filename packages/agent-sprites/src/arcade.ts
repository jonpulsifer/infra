import { roles, type SpriteRecipe } from './recipe.ts';
import type { Drawing, Motion } from './render.ts';

const crests = [
  ['..44...', '...3...', '...3333'],
  ['.....44', '...3333', '...3333'],
  ['..3..4.', '..33333', '..33333'],
  ['...44..', '..3333.', '...3333'],
];
const fins = [
  ['...3333', '...3333', '..33333', '.233333', '2233333', '32.2222'],
  ['4..3333', '33.3333', '2333333', '.233333', '..33333', '...2222'],
  ['...3333', '...3333', '..33333', '3333333', '.233333', '..22222'],
];
export function arcade(
  { box, flush }: Drawing,
  recipe: SpriteRecipe,
  m: Motion,
) {
  const id = roles.indexOf(recipe.role);
  const crest = crests[(id + recipe.seed) % crests.length]!;
  const fin = fins[Math.floor(id / crests.length)]!;
  const beat = Math.floor(m.t / (m.work ? 4 : 12));
  const spread = (beat + recipe.seed) % 2 === 0;
  const rows = [
    ...crest,
    ...fin,
    spread ? '..33.22' : '...3322',
    spread ? '.33..3.' : '...3..3',
    spread ? '....33.' : '..33..3',
  ];
  const top = 4 + Math.round(m.wave(m.work ? 2 : 1));
  for (const side of [-1, 1]) {
    function block(x: number, y: number, c: string, w = 1, h = 1) {
      box(
        16 + side * (14 - x * 2) - (side === 1 ? w * 2 : 0),
        top + y * 2,
        c,
        w * 2,
        h * 2,
      );
    }
    for (const [y, row] of rows.entries())
      for (const [x, c] of [...row].entries()) if (c !== '.') block(x, y, c);
    block(3, 4, 'k', 4, 3);
    block(
      4,
      m.blink ? 6 : 5,
      m.work && beat % 2 ? 'Y' : 'w',
      2,
      m.blink ? 1 : 2,
    );
    block(3, 7, '4');
    if (m.work) block(6, 8, beat % 2 ? 'w' : '4');
  }
  flush();
}
