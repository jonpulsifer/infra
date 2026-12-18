import { type Role, roles, type SpriteRecipe } from './recipe.ts';
import type { Drawing, Motion } from './render.ts';

const hats = [
  '....nnnnnnnn..../..nn33333333nn../.n3333wwww3333n./.n33333ww33333n./..n333wwww333n../.YYYYYYYYYYYYYY.',
  '......3333....../....33333333..../...3333333333Y../..3333wwww3333../..333333333333../..YYYYYYYYYYYY33',
  '...n........n.../..nnn..YY..nnn../..nnnnnnnnnnnn../..nnnwwwwwwnnn../...nnnnnnnnnn.../..333333333333..',
  '......wwww....../...wwwwwwwwww.../..wwwwwwwwwwww../..wwwwwwwwwwww../...wwwwwwwwww.../...3333333333...',
];
type Equipment = { side: 'left' | 'right'; top: number; pixels: string };

const equipment = {
  Cleaner: {
    side: 'left',
    top: -11,
    pixels:
      '........Y/........y/........y/.......oy/.......y/.......y/......oy/......y/......y/......y/.....oy/.....YY/....YYY/...YYYY/...oYYo',
  },
  Coder: {
    side: 'right',
    top: -6,
    pixels: '.dddddd/.dAAbbd/.dAaabd/.dAbbbd/.dddddd/ddsdsdddd/.nnnnnnn',
  },
  Hacker: {
    side: 'left',
    top: -9,
    pixels: '..C/..t/..t/..t/.nnnn/.nCCn/.nddn/.nCdn/.nnnn/.nddnnnn/.nnnn',
  },
  Designer: {
    side: 'left',
    top: -5,
    pixels: '..yyyy/.yFyyY/yypryyy/yywyyoy/yyoyyoyy/.yyoyyy/..yyyy',
  },
  'Music Maker': {
    side: 'right',
    top: -4,
    pixels: '.VV...VV/VVwnwnVV/VVsnwnVV/VVwnwnVVV/VVsnwnVV/.VV...VV',
  },
  Sysadmin: {
    side: 'left',
    top: -6,
    pixels:
      '.....YY/.....ss/.....bb/.bbbbbb/bb...bb/bb....b/bb....bb/.bb..bb/..bbbb',
  },
  Maintenance: {
    side: 'right',
    top: -11,
    pixels:
      '...s...s/...s...w/...sd.dw/...sddsw/....ssw/.....sw/.....sw/.....sw/......sw/......sw/......sw/......sw',
  },
  Wizard: {
    side: 'left',
    top: -10,
    pixels: '..Y/..Y/YYYYY/.YwY/..Yy/...yy/....y/....yy/.....y/.....yy/......y',
  },
  Astronaut: {
    side: 'right',
    top: -8,
    pixels:
      '....s/....d/AbAbdddAbAb/aAaAwYwaAaA/AbAbsssAbAb/....dd/.....dd/......d/......d',
  },
  Gardener: {
    side: 'left',
    top: -4,
    pixels:
      '.....tttt/....tt..t/t...t...t/tt.tttttt/.tttCGGtt/..ttGGGtt/...ttttt',
  },
  Chef: {
    side: 'right',
    top: -2,
    pixels: '.ssss/ssssss/dddddndddd/.nnnn/..nn',
  },
  Alchemist: {
    side: 'left',
    top: -7,
    pixels:
      '...YY/...ww/...ww/..wsdw/..wddw/.wCCCCw/.wCtCCww/wCtCCCtw/wCCCCCCw/.wwwwww',
  },
} as const satisfies Record<Role, Equipment>;

export function pirate(
  { box, stamp, flush }: Pick<Drawing, 'box' | 'stamp' | 'flush'>,
  recipe: SpriteRecipe,
  m: Pick<Motion, 'work' | 'action' | 'wave' | 'blink'>,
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
  const tool = equipment[recipe.role];
  const left = tool.side === 'left';
  const handLift = (onLeft: boolean) =>
    m.work ? Math.round(m.action * (onLeft ? 2 : -2)) : 0;
  for (const [y, row] of rows.entries())
    for (const [x, c] of [...row].entries()) {
      if (c === '.') continue;
      const hand = y >= 14 && y <= 16 && (x < 4 || x >= 12);
      const lift = hand ? handLift(x < 4) : 0;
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
  const toolY = 1 + edge(16) + bob + handLift(left);
  for (const [y, row] of tool.pixels.split('/').entries()) {
    const pixels = left ? row : [...row].reverse().join('');
    stamp(left ? 1 : 31 - row.length, toolY + tool.top + y, pixels);
  }
  box(left ? 7 : 22, toolY, skin, 3, 1);
  flush();
}
