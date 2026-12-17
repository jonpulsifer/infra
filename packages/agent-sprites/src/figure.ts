import type { Character, Drawing, Motion } from './render.ts';

const shirt: Record<Character['kind'], string> = {
  Cleaner:
    '..ZZZ.../.677776./677ww776/6swwwws6/6ewwwws6/6ewssws6/6ewwwws6/6wweews6/swwwwwss/ssssssss',
  Coder:
    '.555555./56677665/56766665/56w76w65/56w76w65/56666665/56777665/56555565/56666665/55555555',
  Hacker:
    '.555555./56555565/56566565/55t55t55/55c55c55/55555555/55555555/56c55c65/555tt555/55c55c55',
  Designer:
    '..ZZZ.../.777776./68777776/68ewee76/68eeTe76/.epeTeT./.errttT./.eeebAT./eeYeAeeT/TeTTTTTT',
  'Music Maker':
    '.555555./56677665/57swws65/57swws65/56swws65/56siis65/56swws65/56swws65/55555555',
  Sysadmin:
    '..5555../56766765/56b66b65/565bb565/56swws65/56sAss65/55555555/56656665/55555555',
  Maintenance:
    '..ZZZZ../oYyyyyyo/y6YyyY6y/yY6666Yy/56677665/567bb765/56666665/BBBRRBBB/RmBYYBmR/BRBooBRB',
  Wizard:
    '..8888../.788886./67888876/67788776/66777766/66777766/RRRyyRRR/RmmYYmmR/56677665/56677665',
  Astronaut:
    '..dddd../.sswwss./swwwwwws/swnnndws/swGAbdws/swnnndws/swwwwwws/ssArAsss/dddddddd/sswsswss',
  Gardener:
    '..4444../.67ww76./67w77w76/67Y77Y76/66777766/67oYYo76/67oyyo76/66666666/56666665',
  Chef: '..hrhr../.wrrrww./wswhrwss/wwiwwiws/wwwwwwws/wwiwwiws/wwwwwwws/RmhrrhmR/wwwwwwss/sswwwsss',
  Alchemist:
    '..6666../.688886./678ee876/678ee876/678ee876/678ee876/56777765/RRyyRRRR/5tYY5c65/5G665t65',
};
const hats: Partial<Record<Character['hat'], [number, number, string]>> = {
  kerchief: [
    -6,
    4,
    '....222222.../..233444332../.23444333332./.34333333332./2443333333332/222wwwwwwwww2/22...........',
  ],
  hardhat: [
    -6,
    4,
    '....yYYyy..../..yYYeYYyyo../.yYeYeYYoyyo./.yYeYeYYoyyo./yYYYYYYYYYYyo/yYyyyyyyyyyyyo/oooooooooooooo',
  ],
  tuft: [
    -6,
    3,
    '........33.../..3..33432.3./.23334433332./..33433333323/2334333333332/.334332333332/2333223223322/.22...2...22.',
  ],
  beret: [
    -7,
    3,
    '.........2...../.....2233332.../...2344443332../..234333333332./.23333333333332/233333332222221/.2222211111....',
  ],
  wizard: [
    -9,
    2,
    '..........33......./.........3433....../........344332...../.......34433332..../......344333YY32.../.....2222222Y2222../...233333333333333./2333444444443333332/.22222222222222222.',
  ],
  chef: [
    -6,
    2,
    '.....www...../..wwwwewwww../.wwwwwwwwwww./wwwewwwwwewww/wwwswwwwwswww/.swswwwwwsws./..wwwwwwwww../..sssssssss..',
  ],
  straw: [
    -8,
    3,
    '.......YYY......./.....YYeeYYy...../....YeeYyYYYy..../....YyYYyYYyy..../...tGGGGGGGttt.../.YYYYYYYYYYYYYYY./YeeeYYYYYYyyyyyyo/.oyyyyyyyyyyyooo.',
  ],
  goggles: [
    -6,
    4,
    '....333332.../..344333332../.34433333332./.333333333332/2RyyyRRyyyRR2/2yCwbyybwCyo2/.oyyoooyyoo..',
  ],
};

export function figure(drawing: Drawing, character: Character, motion: Motion) {
  const { box, stamp, line, flush, star } = drawing;
  const { x, y, t, step, work, wave, walk, round, blink } = motion;
  const { kind, hat, body, mode, eyes, cut } = character;
  const cat = body === 'Cat';
  const bot = body === 'Robot';
  const ink = body === 'Inky';
  const human = body === 'Human';
  const cloak = kind === 'Hacker' || kind === 'Wizard';
  const space = kind === 'Astronaut';
  const sway = round(wave(2) * 1.4);
  const ground = motion.float && !walk ? y : 0;

  if (cat) {
    const z = round(wave() * 2);
    line(x - 4, 25 + y, x - 9, 24 + y, '1', 2);
    line(x - 9, 24 + y, x - 10, 20 + z + y, '2', 2);
    box(x - 10, 19 + z + y, '3', 2, 3);
    box(x - 10, 18 + z + y, '4', 2, 2);
    flush();
  }
  if (kind === 'Cleaner' && human) {
    stamp(x - 8, 6 + y, '..RRR./.RmmRR/RBRRRB/Rrhrrh/.BBBB.');
    stamp(x - 8, 10 + y + sway, '.hh./hrh./h...');
    flush();
  }
  if (human && (kind === 'Designer' || kind === 'Alchemist' || cut === 1)) {
    stamp(
      x - 7,
      8 + y,
      '.22222/233321/233221/322211/321111/32111./22111./22111./32111./32111.',
    );
    line(x - 6, 16 + y, x - 7 + sway, 20 + y, '2', 2);
    box(x - 6 + sway, 20 + y, '3');
    flush();
  }
  if (cloak) {
    stamp(
      x - 6,
      14 + y,
      '..555555555../.56655665555./.65555555555./.65555555555./5655555555555/5655555555555/5655555555555/5655555555555',
    );
    for (let i = 0; i < 11; i++) {
      const u = x - 9 + i;
      const v = 24 + y + round(wave(2, i / 7) * 1.2);
      line(x - 5 + i, 17 + y, u, v, '5', 2);
      box(u, v, kind === 'Hacker' ? 'c' : '6', 1, 2);
    }
    if (kind === 'Hacker') {
      line(x - 5, 17 + y, x - 10, 21 + y + sway, 'i', 2);
      box(x - 9, 23 + y + sway, 't', 2);
    }
    flush();
  }
  if (kind === 'Coder') {
    stamp(
      x - 7,
      15 + y,
      '.RRRR/ommmR/oTmmR/ommmR/RYYRR/RooRR/RmmRR/RmmRB/.RRRB',
    );
    flush();
  }
  if (space || kind === 'Sysadmin') {
    stamp(
      x - 7,
      14 + y,
      '.ssss/dwwww/dssss/dnnsd/dGGsd/dnnsd/dGGsd/dnnsd/ddddd/.nnn.',
    );
    box(x + 4, 16 + y, 'd', 3, 7);
    flush();
    if (space) {
      for (const side of [-6, 4]) {
        const h = work ? 3 + round(wave(6, side * 0.03) * 1.4) : 2;
        box(x + side, y + 23, 'A', 3, h);
        box(x + side + 1, y + 23, 'C', 1, h + 1);
        box(x + side + 1, y + 24 + h, 'b');
      }
      flush(false);
    }
  }
  if (kind === 'Gardener') {
    stamp(x - 7, 16 + y, 'G.GG../tGtGG./.cttc./oyYyyo/oyoyoy/Royoyo/Rooooo');
    flush();
  }
  if (ink) {
    for (let i = 0; i < 4; i++) {
      const a = x - 6 + i * 3;
      const drift = round(wave(walk ? 2 : 1, i / 4));
      const v = ground + 26 + drift;
      line(a + 1, 22 + y, a, v, 'J', 2);
      box(a, v - 1, 'Z', 2, 2);
      box(a + (i < 2 ? -1 : 1), v, 'Z', 2);
      box(a + (i < 2 ? -1 : 1), v, 'Q');
      flush();
    }
  } else {
    for (const side of [-1, 1]) {
      const d = step * side;
      const raise = walk ? round(Math.max(0, d) * 3) : 0;
      const foot = x + (side === -1 ? -4 : 1) + round(d * 1.5);
      const v = 28 + ground - raise;
      const denim = space
        ? 's'
        : bot
          ? 'd'
          : kind === 'Maintenance'
            ? 'a'
            : kind === 'Cleaner'
              ? 'A'
              : kind === 'Designer'
                ? 'c'
                : 'n';
      line(x + side * 2 - 1, 21 + y, foot, v - 3, denim, 3);
      box(
        foot,
        v - 4,
        space ? 'w' : bot ? 's' : kind === 'Cleaner' ? 'b' : 'd',
        2,
        2,
      );
      const shoe = space
        ? 's'
        : bot
          ? 'n'
          : kind === 'Cleaner'
            ? 'o'
            : kind === 'Hacker'
              ? 'i'
              : 'B';
      box(foot, v - 2, shoe, 3, 3);
      box(foot, v - 1, shoe, 4, 2);
      box(
        foot + 1,
        v - 1,
        space ? 'w' : bot ? 's' : kind === 'Cleaner' ? 'Y' : 'm',
        2,
      );
      box(
        foot,
        v - 2,
        kind === 'Coder' || kind === 'Music Maker'
          ? 'r'
          : space
            ? 'A'
            : bot
              ? '3'
              : kind === 'Maintenance'
                ? 'y'
                : 'R',
        3,
      );
      if (['Coder', 'Music Maker', 'Chef', 'Astronaut'].includes(kind))
        box(foot, v, 'w', 4);
      flush();
    }
  }

  stamp(x - 3, y + 14, shirt[kind]);
  if (kind === 'Coder') {
    line(x - 3, y + 16, x + 3, y + 22, 'R');
    stamp(x - 3, y + 18, 'y./YY');
  }
  if (kind === 'Maintenance' || kind === 'Sysadmin') {
    stamp(x - 5, 20 + y, 'Rmm/RyR/BRB');
  }
  if (kind === 'Wizard') {
    stamp(x - 5, 23 + y, '56677777665/66776677666/67766667776/yYYYYYYYYYy');
  }
  if (kind === 'Alchemist') {
    stamp(x - 6, 23 + y, '.5677e777765./56777e7777765/56888e8888865');
  }
  if (kind === 'Cleaner') {
    box(x - 4, y + 22, 's');
    box(x + 5, y + 22, 's');
  }
  if (character.detail === 'patch') stamp(x - 2, 18 + y, 'Y.Y/YYY/.o.');
  if (
    kind === 'Designer' ||
    character.detail === 'scarf' ||
    kind === 'Hacker'
  ) {
    const color = kind === 'Hacker' ? '2' : 'r';
    box(x - 4, 15 + y, color, 9, 2);
    box(x - 3, 15 + y, kind === 'Hacker' ? '3' : 'p', 5);
    line(x - 4, y + 16, x - 9, y + 16 + sway, color, 2);
    box(x - 10, y + 16 + sway, color, 2);
  }
  flush();

  const X = x + (work && character.tool === 'broom' ? round(motion.action) : 0);
  const Y = y + (work && ['laptop', 'deck'].includes(character.tool) ? 1 : 0);
  if (hat === 'hood') {
    stamp(
      X - 7,
      Y + 3,
      '......2221...../....2ddnniii.../...2dnnnnnnni../..2nnniiiinnni./.2dnniikkkiini./.2nniikkkkkiini/2dnniikkkkkiini/2nniikkkkkkkiii/2nniikkkkkkkiii/2nniikkkkkkkiii/.2niikkkkkkkii./.2nniikkkkiiii./..2nniiiiiiii../...22nniiii....',
    );
    flush();
  }
  if (cat) {
    stamp(
      X - 6,
      Y + 4,
      '3...........3/33.........33/3P3.......3P3/3Pp3333333pP3/3333333333333',
    );
    flush();
  }
  if (bot) {
    if (hat !== 'dome') {
      line(X + 3, Y + 6, X + 4, Y + 3, 'd');
      box(X + 4, Y + 3, 'G', 2, 2);
      box(X + 4, Y + 3, 'w');
    }
    stamp(
      X - 6,
      Y + 7,
      '.23333333332./23wwwwwwwww32/3wsssssssssw3/3siiiiiiiiis3/3siiiiiiiiis3/2siiiiiiiiis2/2siiiiiiiiis2/.2ssdddddss2./..222222222..',
    );
  } else if (ink) {
    stamp(
      X - 5,
      Y + 6,
      '...33333.../.334443332./.3ww433333./33443333332/33333333332/33333333332/33333333332/23333333332/22333333322/2.22.2.22.2',
    );
  } else {
    stamp(
      X - 5,
      Y + 6,
      '...JJJJJ.../.JZZZZZZZJ./.JZZZZZZZJ./.ZQQQQQQQZ./JZQQQQQQQZJ/ZZQQQQQQQZZ/JZQQQQQQQZJ/.JZQQQQQZJ./..JZZZZZJ../....JJJ....',
    );
    if (cat) {
      box(X - 4, Y + 9, '3', 9);
      box(X - 3, Y + 13, 'e', 7, 2);
      box(X, Y + 13, 'B');
      box(X - 6, Y + 13, 'i', 3);
      box(X + 4, Y + 13, 'i', 3);
    }
    if (human) {
      const locks =
        kind === 'Cleaner' || kind === 'Maintenance'
          ? 'R'
          : kind === 'Wizard'
            ? 's'
            : kind === 'Chef'
              ? 'B'
              : '2';
      box(X - 5, Y + 8, locks, 2, 4);
      box(X + 4, Y + 8, locks, 2, 3);
      box(X - 4, Y + 7, locks, 9, 2);
      box(X - 3, Y + 9, locks, 2);
      box(X + 2, Y + 9, locks);
    }
  }
  if (!bot && eyes !== 'visor') {
    box(X - 4, Y + 13, human ? 'F' : 'p', 2);
    box(X + 3, Y + 13, human ? 'F' : 'p', 2);
  }
  const eye = bot ? 'C' : character.color === 'Ink' && !human ? 'w' : 'k';
  if (eyes === 'visor') {
    stamp(X - 5, Y + 10, 'iiiiiiiiiii/nGGGGGGGGGn/itCCtttCCti/iiiiiiiiiii');
    box(X - 4 + (Math.floor(t / 5) % 9), Y + 11, 'w');
  } else {
    if (eyes === 'glasses') {
      stamp(
        X - 5,
        Y + 9,
        'iiiiii.iiii/iwPPiiiiwwi/iPPPi.iPPPi/iwPPi.iPPPi/.iii...iii.',
      );
      box(X, Y + 10, 'i', 2);
      box(X + 1, Y + 9, 'i', 4);
    }
    for (const side of [-1, 1]) {
      const u = X + side * 3 + (side === -1 ? 1 : 0);
      const v = Y + 11;
      if (blink || (mode === 'wink' && side === 1)) box(u - 1, v + 1, eye, 2);
      else if (mode === 'happy') {
        box(u, v, eye);
        box(u - 1, v + 1, eye);
        box(u + 1, v + 1, eye);
      } else {
        box(u, v, eye, bot || ink ? 2 : 1, 2);
        if (ink) box(u, v, 'w');
      }
    }
  }
  if (!cat) box(X, Y + 13, human ? 'R' : eye);
  if (kind === 'Wizard' && human)
    stamp(X - 4, Y + 13, 'wwewRewws/swwwwwwss/.swwwwss./..swwss../...sss...');
  if (kind === 'Maintenance' && human)
    stamp(X - 3, Y + 13, 'RBBRBBR/.RmmmR./..RRR..');
  flush();

  const hatArt = hats[hat];
  if (hatArt) {
    const [u, v, art] = hatArt;
    stamp(X + u, Y + v, art);
    if (hat === 'kerchief') stamp(X - 8, Y + 8, '3.33/2332/22../3...');
    if (hat === 'tuft' && cut === 2) stamp(X - 3, Y + 3, '33./433');
    flush();
  }
  if (hat === 'phones' || hat === 'headset') {
    stamp(
      X - 6,
      Y + 4,
      '...ddddddd.../..ssiiiiiss../.dn.......nd./.d.........d./.d.........d.',
    );
    for (const a of [-7, 5]) {
      stamp(
        X + a,
        Y + 9,
        hat === 'phones'
          ? '.d./dYy/nYY/nYY/nyo/.n.'
          : '.n./dsn/swn/dsn/dnn/.i.',
      );
    }
    if (hat === 'headset') {
      line(X + 5, Y + 13, X + 3, Y + 15, 's');
      box(X + 1, Y + 15, 'd', 3);
    }
    flush();
  }
  if (hat === 'dome') {
    stamp(
      X - 7,
      Y + 3,
      '....swwwwws..../..swwwwwwwwws../.swwssssssswws./.wwdnnnnnnndww./swnaAAbbbAaanws/wwaCwCbbbbAAaww/wwbwwbAAAAAaaww/wwbCbaaaaaaaiww/wwAaaaiiiiinaww/swaiiiinnnnaAws/.sAAAaaaaAAbws./.ssbbbbbbbbsss./..sswwwwwwwss../....sddddds....',
    );
    flush();
  }
  if (character.detail === 'stars') {
    star(5, 6 + sway, 'Y');
    star(26, 4 - sway, 'C');
    flush(false);
  }
}
