import type { Character, Drawing, Motion } from './render.ts';

function expression(drawing: Drawing, character: Character, motion: Motion) {
  const { box, stamp, flush } = drawing;
  const { x, y, round, work, action, blink } = motion;
  if (
    character.body === 'Robot' ||
    character.eyes === 'visor' ||
    character.hat === 'dome'
  )
    return;
  const u = x + (work && character.tool === 'broom' ? round(action) : 0);
  const v =
    10 + y + (work && ['laptop', 'deck'].includes(character.tool) ? 1 : 0);
  const human = character.body === 'Human';
  const ink = character.body === 'Inky';
  const eye = character.color === 'Ink' && !human ? 'w' : 'i';
  const skin = human ? 'Q' : 'Z';
  box(u - 3, v, skin, 7, 3);
  if (character.eyes === 'glasses') {
    stamp(
      u - 5,
      v - 1,
      '.iiii.iiii./iwwQQiwwQQi/iQeeQeQeeQi/iQeeQiQeeQi/.iiii.iiii.',
    );
    box(u, v, 'i', 1, 3);
    box(u + 1, v, 'w');
  }
  for (const side of [-1, 1]) {
    const a = u + side * 2 - (ink && side < 0 ? 1 : 0);
    if (blink || (character.mode === 'wink' && side === 1))
      box(a - 1, v + 2, eye, 2);
    else if (character.mode === 'happy') {
      box(a, v + 1, eye);
      box(a - 1, v + 2, eye);
      box(a + 1, v + 2, eye);
    } else {
      box(a, v + 1, eye, ink ? 2 : 1, 2);
      if (ink) box(a, v + 1, 'w');
    }
  }
  if (
    !['Wizard', 'Maintenance'].includes(character.kind) &&
    character.eyes !== 'glasses'
  )
    box(u, v + 3, human ? 'm' : 'i');
  flush(false);
}
export function gear(drawing: Drawing, character: Character, motion: Motion) {
  const { stamp, box, line, flush, star } = drawing;
  const { x, y, t, round, wave, action, walk, work, step } = motion;
  const { tool, kind, body } = character;
  expression(drawing, character, motion);
  const grip =
    body === 'Robot'
      ? 's'
      : kind === 'Cleaner' || kind === 'Maintenance'
        ? 'Y'
        : kind === 'Hacker'
          ? 'G'
          : 'Z';
  const sleeve =
    kind === 'Astronaut' || kind === 'Chef'
      ? 'w'
      : kind === 'Maintenance'
        ? 'y'
        : '7';
  const swing = round(step * 2);
  const pulse = round(wave(2));
  const lift = work ? round(action * 2) : 0;
  function hand(u: number, v: number) {
    box(u - 1, v - 1, 'X', 3, 3);
    box(u - 1, v - 1, grip, 3, 2);
    box(u - 1, v - 1, 'Q');
    flush();
  }
  function arm(d: number, u: number, v: number, show = true) {
    const a = x + (d < 0 ? -5 : 3);
    const j = 17 + y;
    line(a, j, u - 1, v - 1, '5', 3);
    line(a, j, u - 1, v - 1, sleeve, 2);
    box(a, j, '8', 2);
    flush();
    if (show) hand(u, v);
  }
  function left() {
    arm(-1, x - 5 + round(step), 21 + y + swing);
  }
  function motes(cx: number, cy: number, c: string) {
    for (let i = 0; i < 3; i++) {
      const q = (t + 8 * i) % 24;
      box(
        cx + (i - 1) * 2 + round(wave(2, i * 0.3)),
        cy - Math.floor(q / 4),
        q < 9 ? 'w' : c,
      );
    }
  }
  switch (tool) {
    case 'broom': {
      const tip = work ? 20 + round(action * 5) : 24 - swing;
      const base = walk ? 23 + round(step) : 24;
      const top = work ? x + 6 - round(action) : x + 5;
      const high = y + 10;
      const at = (v: number) =>
        round(top + ((tip - top) * (v - high)) / (base - high));
      const v = y + 17 + lift;
      if (work) arm(-1, at(v + 3) - 2, v + 3, false);
      else left();
      arm(1, at(v), v, false);
      line(top, high, tip, base, 'R', 2);
      line(top, high, tip, base, 'T');
      box(top, high, 'e');
      stamp(
        tip - 3,
        base - 2,
        '...RR.../..oyyo../..YYYY../.hrrrhh./.yYeYYy./oYYeYyyo/oyYyYyyo',
      );
      box(tip - 3, base + 4, 'Y');
      box(tip + 2, base + 4, 'Y');
      flush();
      hand(at(v), v);
      if (work) hand(at(v + 3) - 1, v + 3);
      if (work) {
        for (let i = 0; i < 6; i++) {
          const a = (t + i * 4) % 24;
          box(
            15 + ((i * 5) % 14),
            28 - round(Math.sin((a * Math.PI) / 24) * (1 + (i % 3))),
            a < 8 ? 'e' : a < 16 ? 's' : 'd',
          );
        }
        star(tip + 4, 23 + round(wave(4)), 'Y', t % 12 < 8 ? 1 : 0);
        if (t % 24 > 10) star(7, 24 - pulse, 'C');
      }
      break;
    }
    case 'laptop': {
      const u = x - 1;
      const v = 17 + y - (work ? 0 : swing);
      arm(-1, x - 4, v + 4, false);
      arm(1, x + 7, v + 4, false);
      stamp(
        u + 1,
        v,
        '.ssssssssd/.diiiiiiid/.diiiiiiid/diiiiiiid./diiiiiiid./nsssssssd.',
      );
      box(u - 4, v + 6, 's', 13);
      box(u - 3, v + 6, 'w', 5);
      box(u - 1, v + 5, 'd', 2);
      stamp(u + 3, v + 1, 'G../.G./G..');
      const len = work ? 1 + (Math.floor(t / 3) % 4) : 2;
      box(u + 6, v + 2, 'G', len);
      if (t % 16 < 9) box(u + 6 + Math.min(len, 2), v + 3, 'C');
      flush();
      hand(
        u - 2 + (work ? round(wave(3)) : 0),
        v + 4 - (work ? round(wave(6)) : 0),
      );
      hand(u + 10, v + 4 + (work ? round(wave(6)) : 0));
      if (work) {
        const a = round(wave(2));
        stamp(23, 6 + a, '.C...C./C.....C/.C...C.');
        line(27, 5 + a, 25, 9 + a, 'G');
        if (t % 12 < 6) box(23, 12 - a, 't');
      }
      break;
    }
    case 'wrench': {
      const j = x - 6;
      const v = Math.min(23, 23 + y + swing);
      arm(-1, j + 1, v - 1, false);
      stamp(
        j - 3,
        v,
        '.dsssd../.n...n../rrrrrrrh/Frrrrrrh/hhhsshhh/rrrrssrh/hhhhhhhh',
      );
      flush();
      hand(j, v);
      const u = x + 6;
      const z = 20 + y + lift;
      const r = work ? round(action * 2) + 3 : 3;
      arm(1, u, z, false);
      line(u - 1, z + 2, u + r, z - 5, 'd', 2);
      line(u - 1, z + 2, u + r, z - 5, 'w');
      stamp(u + r - 2, z - 8, '.s..s/ws..s/ws.sd/.wssd/..sd.');
      flush();
      hand(u, z);
      if (work) {
        if (t % 24 < 13) star(27, 11 + pulse, 'Y');
        box(29, 14 - pulse, 'y');
        box(25, 9 + pulse, 'Y');
      }
      break;
    }
    case 'deck': {
      const v = 20 + y;
      arm(-1, x - 5, v + 1, false);
      arm(1, x + 6, v + 1, false);
      stamp(
        x - 5,
        v - 2,
        '.dddddddddd./nssnnnnnnnsd/nGiiiiiiiisd/ntiiiiiiiisd/nnGGntntnGdn/.nnnnnnnnnn.',
      );
      box(x - 2, v, 't', 2);
      box(x + 1, v, 'G', t % 8 < 4 ? 2 : 4);
      flush();
      hand(x - 5, v + 2 + (work ? pulse : 0));
      hand(x + 6, v + 2 - (work ? pulse : 0));
      for (const side of [-1, 1])
        for (let i = 0; i < (work ? 3 : 1); i++) {
          const a = (t + i * 7 + (side === 1 ? 0 : 12)) % 24;
          const u = x + side * (8 + i * 2);
          const z = 5 + Math.floor(a * (work ? 0.7 : 0.45));
          box(u, z, 'G');
          box(u, z - 1, 't');
          box(u, z - 3, 'c');
          if (i === 1) box(u + 1, z, 'G');
        }
      break;
    }
    case 'palette': {
      const a = x - 8;
      const j = 19 + y + swing;
      arm(-1, x - 4, j + 1, false);
      stamp(
        a,
        j,
        '..eeeeee./.eerrYYee/eerrryYTe/ebbeT..Te/eAAeeGGTT/.eevvttT./..eVVTT..',
      );
      flush();
      hand(a + 6, j + 4);
      const u = x + 6;
      const v = y + 20 + lift;
      const tip = work ? 25 + round(wave(2, 0.25) * 2) : x + 9;
      arm(1, u, v, false);
      line(u - 1, v + 2, tip, v - 6, 'R', 2);
      line(u - 1, v + 2, tip, v - 6, 'T');
      box(tip, v - 6, 's', 2, 2);
      box(tip, v - 8, 'r', 2, 2);
      box(tip + 1, v - 9, 'p');
      flush();
      hand(u, v);
      if (work) {
        const dots: [number, number][] = [
          [23, 7],
          [24, 6],
          [25, 7],
          [26, 8],
          [27, 7],
          [28, 6],
          [29, 7],
          [29, 8],
          [28, 9],
          [27, 10],
          [26, 11],
          [25, 10],
          [24, 9],
          [23, 8],
        ];
        dots.slice(0, Math.min(14, Math.floor(t / 2) + 1)).forEach(([i, j]) => {
          box(i, j, t < 36 ? 'r' : 'P');
        });
        if (t >= 28) star(28, 4, 'Y');
      }
      break;
    }
    case 'keys': {
      const v = y + 20;
      arm(-1, x - 5, v, false);
      arm(1, x + 6, v - 1, false);
      stamp(
        x - 7,
        v,
        '..nnnnnnnnnnnn./.iirYtniiiiiinn/nnwwiwiwwiwiwwn/nniwiwiwwiwiwwn/nniwwwwwwwwwwwn/.nnnnnnnnnnnnn.',
      );
      line(x + 6, v + 1, x + 10, v - 3, 'n', 3);
      line(x + 6, v + 1, x + 10, v - 3, 'p');
      box(x + 10, v - 3, 's', 2);
      flush();
      hand(x - 4 + (work ? round(wave(4) * 2) : 0), v + 1);
      hand(x + 8, v - 1 + pulse);
      for (let i = 0; i < (work ? 3 : 1); i++) {
        const a = (t + i * 8) % 24;
        const u = i === 1 ? 2 : 25 + (i === 2 ? 2 : 0);
        const z = 13 - Math.floor(a * 0.45);
        stamp(u, z, i ? '..YY/..Y./.YY./.YY.' : '..pp/..p./.pp./.pp.');
      }
      break;
    }
    case 'cable': {
      const v = y + 20;
      arm(-1, x - 5, v, false);
      arm(1, x + 5, v, false);
      stamp(
        x - 11,
        v - 2,
        'ddddddd/snnnnnd/sGGiiid/snnnnnd/sYYiiid/snnnnnd/sGGiiid/snnnnnd/ddddddd',
      );
      const u = x + 6 + (work ? round(wave(2) * 2) : 0);
      const h = v + lift;
      for (let i = 0; i <= 18; i++) {
        const q = i / 18;
        box(
          round((x - 6) * (1 - q) + u * q),
          round(v + 3 + (h - v - 3) * q + Math.sin(q * Math.PI) * 3),
          'A',
          2,
          2,
        );
      }
      box(u, h - 3, 'b', 2, 5);
      stamp(u - 1, h - 5, 'syys/wssw/.dd.');
      flush();
      hand(x - 5, v);
      hand(u, h);
      box(x - 10, v + 4, t % 8 < 4 ? 'C' : 't', 2);
      if (work && t % 12 < 8) star(u + 2, h - 7, 'Y');
      break;
    }
    case 'wand': {
      left();
      const v = y + 20 + lift;
      const u = x + 7;
      arm(1, u, v, false);
      line(u, 26 + y, u + 1, v - 8, 'R', 2);
      line(u, 26 + y, u + 1, v - 8, 'y');
      stamp(u - 1, v - 10, 'y...y/YY.YY/.YYY./..Y..');
      flush();
      hand(u, v);
      const orb = v - 12 + pulse;
      stamp(u, orb - 2, '.Y./YeY/YwY/.Y.');
      if (work)
        for (let i = 0; i < 7; i++) {
          const phase = i / 7;
          const a = u + 1 + round(wave(1, phase) * 5);
          const z = orb + round(wave(1, phase + 0.25) * 4);
          if (i % 3 === 0) star(a, z, 'Y');
          else box(a, z, i % 2 ? 'C' : 'p');
        }
      break;
    }
    case 'satellite': {
      left();
      const u = x + 5;
      const v = 20 + y - lift;
      arm(1, u, v, false);
      const j = work ? 24 + round(wave(1)) : 24;
      const z = work ? 9 + round(wave(2) * 4) : 13 + pulse;
      line(u, v, 25, 22 + y, 's');
      line(25, 22 + y, 27, 19 + y, 's');
      line(27, 19 + y, j, z + 2, 's');
      stamp(j - 4, z - 2, '....s..../...dwd.../AbAsYsAbA/aAasssaAa/...ddd...');
      flush();
      hand(u, v);
      if (t % 8 < 5) star(j, z - 3, 'r');
      break;
    }
    case 'watering can': {
      left();
      const u = x + 2;
      const v = y + 19 + lift;
      arm(1, x + 5, v, false);
      stamp(
        u,
        v - 2,
        '..addd.../.ds..d.../.sbbbA.../sbbbbAA../sbbbAAa.A/AbbbAaaAA/AAAAAaa../.aaaaa...',
      );
      line(u + 6, v + 4, u + 10, v + 1, 'A', 2);
      box(u + 10, v, 's', 2, 2);
      flush();
      hand(u + 2, v);
      if (work) {
        for (let i = 0; i < 3; i++)
          box(27 + i, 21 + ((i * 2 + Math.floor(t / 3)) % 6), 'C', 1, 2);
        const z = 28 - Math.min(4, Math.floor(t / 7));
        box(26, z, 't', 1, 30 - z);
        box(25, 27, 'G');
        box(27, 28, 'G');
        if (t > 15) stamp(25, z - 1, '.p./pYp/.r.');
      }
      break;
    }
    case 'pan': {
      left();
      const u = x + 3;
      const v = 20 + y - lift;
      arm(1, u, v, false);
      line(u - 1, v + 1, u + 4, v, 'R', 2);
      stamp(u + 2, v - 1, 'sddddddds/.nnnnnnn./..iiiii..');
      flush();
      hand(u, v + 1);
      const a = (t % 24) / 24;
      const h = work ? round(Math.sin(a * Math.PI) * 10) : 0;
      if (work && h > 5 && h < 10) box(u + 6, v - h - 3, 'Y', 1, 4);
      else stamp(u + 4, v - h - 3, '.YYY./YeYYy/oyyyo');
      if (work && h > 7) star(u + 3, v - h - 5, 'Y');
      break;
    }
    case 'flask': {
      left();
      const u = x + 3;
      const v = y + 17 + lift;
      arm(1, u + 2, v + 4, false);
      stamp(
        u,
        v,
        '..wwww../...Cs.../...Cs.../..wCCs../.wGGGts./wGCGGtts/wGGGttts/.ssssss.',
      );
      flush();
      hand(u, v + 5);
      motes(u + 3, v - 1, 'G');
      if (work) star(u + 4, v - 7 + pulse, 'G');
      break;
    }
  }
}
