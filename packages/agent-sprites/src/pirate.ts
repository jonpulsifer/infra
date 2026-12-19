import type { Actor, Drawing, Motion } from './render.ts';

function captain({ box, stamp, line, tile }: Drawing, { x, y }: Motion) {
  tile(x - 16, y - 12, 32, 21, 'B');
  box(x - 12, y + 9, 'B', 24, 3);
  box(x - 13, y - 10, 'T', 26, 13);
  box(x - 10, y - 8, 'e', 20, 9);
  box(x - 5, y + 5, 'k', 10, 2);
  box(x - 4, y + 5, 'w', 5, 1);
  for (const s of [-1, 1]) {
    tile(x + s * 16 - 2, y - 4, 4, 6, 'T');
    tile(x + s * 17 - 2, y + 1, 4, 5, 'Y');
    box(x + s * 17 - 1, y + 2, 'B', 2, 3);
    box(x + s * 9, y + 4, 'R', 2, 4);
  }
  line(x - 1, y, x + 13, y - 10, 'k', 2);
  tile(x + 2, y - 6, 10, 7, 'i');
  box(x + 4, y - 5, 'n', 5, 2);
  box(x - 18, y - 13, '2', 36, 4);
  stamp(
    x - 24,
    y - 26,
    '....kkkkkkkk..../..kk33333333kk../.k3322wwww2233k./.k3322wwww2233k./..33222ww22233../.YYYYYYYYYYYYYY.',
    3,
  );
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const u = x + side * (21 - i);
      box(u - 3, y - 22 + i, 'k', 7, 7);
      box(u - 2, y - 21 + i, '1', 5, 4);
      box(u - 2, y - 21 + i, 'Y', 5, 2);
    }
    box(x + side * 16 - 1, y - 15, '2', 3, 3);
  }
  box(x - 3, y - 18, 'k', 2, 3);
  box(x + 1, y - 18, 'k', 2, 3);
  box(x - 18, y - 10, 'o', 36, 2);
}
function shipwright({ box, stamp, tile }: Drawing, { x, y, phase }: Motion) {
  tile(x - 15, y - 16, 30, 24, 'd');
  tile(x - 17, y - 13, 34, 18, 's');
  box(x - 13, y - 10, 'i', 26, 13);
  tile(x + 1, y - 10, 12, 12, 'n');
  box(x + 3, y - 8, 'h', 8, 8);
  box(x + 5, y - 6, 'r', 5, 4);
  stamp(x - 14, y - 14, 'd...d...d...d...d...d...d...d');
  box(x + 3 + Math.floor(phase * 7), y - 7, 'Y', 2, 6);
  for (const s of [-1, 1]) {
    tile(x + s * 18 - 2, y - 8, 4, 11, '2');
    box(x + s * 18 - 1, y - 8, 'Y', 2, 5);
  }
  tile(x - 11, y + 3, 22, 7, 'n');
  stamp(x - 7, y + 5, 's.s.s.s.', 2);
  tile(x - 12, y - 23, 24, 10, '2');
  box(x - 16, y - 18, '3', 32, 6);
  box(x - 19, y - 14, '1', 38, 3);
  box(x - 3, y - 24, 'Y', 6, 11);
  box(x - 1, y - 24, 'w', 2, 10);
}
function quartermaster(
  { box, tile, line, stamp }: Drawing,
  { x, y, wave }: Motion,
) {
  tile(x - 15, y - 16, 30, 19, 's');
  tile(x - 11, y - 3, 22, 14, 's');
  box(x - 14, y - 12, 'w', 28, 13);
  box(x - 10, y - 1, 'w', 20, 10);
  box(x - 2, y, 'k', 4, 3);
  for (const s of [-1, 1]) tile(x + s * 8 - 5, y - 9, 10, 9, 'k');
  for (let i = -2; i <= 2; i++) box(x + i * 4, y + 5, 'd', 2, 5);
  box(x - 9, y + 5, 'i', 18, 2);
  stamp(x - 5, y + 10, 'rrhrr/.rhr./..h..', 2);
  tile(x - 13, y - 21, 26, 10, '2');
  box(x - 9, y - 24, '3', 18, 6);
  tile(x - 17, y - 16, 34, 5, '3');
  box(x - 17, y - 12, '1', 34, 2);
  for (let i = -1; i <= 1; i++) box(x + 8 * i - 1, y - 15, '4', 3, 2);
  line(x - 15, y - 13, x - 24, y - 14 + wave(2) * 3, '2', 5);
  line(x - 15, y - 13, x - 21, y - 6 + wave() * 2, '3', 4);
  tile(x + 15, y - 1, 4, 5, 'Y');
}
export function pirate(g: Drawing, actor: Actor, m: Motion) {
  const { box, tile } = g;
  const { x, y, wave, blink, gaze, wait, success } = m;
  const bones = actor.body === 'Bones';
  const metal = actor.body === 'Rust';
  const footY = 52 - success * 5;
  for (const s of [-1, 1]) {
    const u = x + s * 7 - 5;
    const v = footY - (s > 0 ? wait * 4 * Math.max(0, wave(3)) : 0);
    tile(u, y + 18, 10, Math.max(5, v - y - 15), 'i');
    tile(u - 1, v, 12, 6, metal ? 'n' : 'B');
    box(u, v, metal ? 's' : 'R', 10, 2);
    box(u + 1, v + 3, 'Y', 3, 1);
  }
  tile(x - 14, y + 7, 28, 16, '1');
  box(x - 12, y + 8, '3', 24, 12);
  box(x - 5, y + 9, 'w', 10, 9);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 3; i++)
      box(x + s * (7 - i) - 1, y + 10 + 2 * i, 'Y', 3, 3);
    box(x + s * 10 - 1, y + 15, 'Y', 2, 2);
  }
  box(x - 15, y + 18, 'k', 30, 5);
  tile(x - 4, y + 18, 8, 5, 'Y');
  box(x - 2, y + 19, 'B', 4, 3);
  if (bones) quartermaster(g, m);
  else if (metal) shipwright(g, m);
  else captain(g, m);
  for (const side of bones ? [-1, 1] : [-1]) {
    const u = x + side * 8 + gaze;
    if (bones || metal) {
      if (!blink) box(u - 2, y - 5, 'C', 4, 4);
    } else if (blink) box(u - 3, y - 2, 'k', 7, 2);
    else {
      box(u - 3, y - 6, 'k', 6, 8);
      box(u - 2, y - 5, 'w', 2, 3);
    }
  }
  if (actor.seed % 2) g.star(x + 10, y - 15);
}
