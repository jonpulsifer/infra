import { roles, type SpriteRecipe } from './recipe.ts';
import type { Drawing, Motion } from './render.ts';

const hats = [
  '....nnnnnnnn..../..nn33333333nn../.n3333wwww3333n./.n33333ww33333n./..n333wwww333n../.YYYYYYYYYYYYYY.',
  '......3333....../....33333333..../...3333333333Y../..3333wwww3333../..333333333333../..YYYYYYYYYYYY33',
  '...n........n.../..nnn..YY..nnn../..nnnnnnnnnnnn../..nnnwwwwwwnnn../...nnnnnnnnnn.../..333333333333..',
  '......wwww....../...wwwwwwwwww.../..wwwwwwwwwwww../..wwwwwwwwwwww../...wwwwwwwwww.../...3333333333...',
];
export function pirate(
  { box, flush }: Drawing,
  recipe: SpriteRecipe,
  m: Motion,
) {
  const role = roles.indexOf(recipe.role);
  const hat = recipe.role === 'Chef' ? 3 : (role + recipe.seed) % 3;
  const skin = ['F', 'R', 'm', 'T'][(role + recipe.seed) % 4]!;
  const beard = ['B', 'i', 'o'][Math.floor(role / 4)]!;
  const patch = hat === 0 || hat === 2;
  const rows = [
    ...hats[hat]!.split('/'),
    '...bbssssssbb...',
    patch ? '..bsssssskkkkb..' : '..bssssssssssb..',
    patch ? '..bsskksskkksb..' : '..bsskksskkssb..',
    patch ? '..YsskksskkksY..' : '..YsskksskkssY..',
    '..YssssssssssY..',
    hat === 1 ? '...bsskkkkssb...' : '...bbsskkssbb...',
    hat === 1 ? '....bssssssb....' : '....bbbbbbbb....',
    '...333wssw333...',
    hat === 3 ? '..33wwwwwwww33..' : '..33k33ww33k33..',
    hat === 3 ? '..33wwwwwwww33..' : '..33k33ww33k33..',
    hat === 3 ? '..sswww33wwwss..' : '..sskkkkYYkkss..',
    hat === 3 ? '....wwwwwwww....' : '....33kkkk33....',
    '....kkk..kkk....',
    '...iiii..iiii...',
  ];
  const edge = (n: number) => Math.round(n * 1.5);
  const bob = Math.round(m.wave(m.work ? 2 : 1));
  for (const [y, row] of rows.entries())
    for (const [x, c] of [...row].entries()) {
      if (c === '.') continue;
      const hand = y >= 14 && y <= 16 && (x < 4 || x >= 12);
      const lift = hand && m.work ? Math.round(m.action * (x < 4 ? 2 : -2)) : 0;
      const blink =
        m.blink &&
        y === 8 &&
        (x === 5 || x === 6 || (!patch && (x === 9 || x === 10)));
      const ink = c === 's' || blink ? skin : c === 'b' ? beard : c;
      box(
        4 + edge(x),
        1 + edge(y) + bob + lift,
        ink,
        edge(x + 1) - edge(x),
        edge(y + 1) - edge(y),
      );
    }
  flush();
}
