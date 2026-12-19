import type { Actor, Drawing, Motion } from './render.ts';

function inky({ box, line }: Drawing, { x, y, wave }: Motion) {
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const u = x + side * (4 + 6 * i);
      const v = y + 23 - i * 2 + wave(2, i / 6 + side * 0.12) * 3;
      const tip = u + side * (2 + wave(1, i / 4) * 2);
      line(u, y + 10, tip, v, '1', 7);
      line(u, y + 10, tip, v - 1, '3', 5);
      box(tip - 1, v - 2, '4', 2, 2);
    }
  }
  box(x - 13, y - 22, '1', 26, 39);
  box(x - 17, y - 19, '1', 34, 35);
  box(x - 21, y - 13, '1', 42, 27);
  box(x - 12, y - 21, '3', 24, 36);
  box(x - 16, y - 18, '3', 32, 32);
  box(x - 20, y - 12, '3', 40, 24);
  box(x + 16, y - 12, '2', 4, 24);
  box(x - 16, y + 12, '2', 32, 3);
  box(x - 12, y - 16, 'w', 8, 4);
  box(x - 15, y - 12, '4', 3, 3);
}
function claws({ box, line, tile }: Drawing, { x, y, wave }: Motion) {
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const u = x + side * (24 - i * 5);
      const v = y + 10 + i * 3 + wave(2, 0.2 * i) * 2;
      line(x + side * 10, y + 6, u, v, '2', 4);
      line(u, v, u + side * 2, v + 5, '3', 3);
    }
    tile(x + side * 10 - 3, y - 16, 6, 13, '2');
    tile(x + side * 10 - 6, y - 19, 12, 12, '4');
  }
  tile(x - 17, y - 6, 34, 18, '1');
  box(x - 21, y - 2, '2', 42, 11);
  box(x - 18, y - 4, '3', 36, 11);
  box(x - 11, y + 7, '4', 22, 5);
  box(x - 14, y - 3, 'w', 6, 2);
}
function volt({ box, line, star }: Drawing, { x, y, wave, phase }: Motion) {
  for (let i = -2; i <= 2; i++) {
    const u = x + i * 7;
    const tip = y + 25 - Math.abs(i) * 2;
    const a = wave(2, i / 7) * 4;
    line(u, y + 7, u + a, y + 17, '2', 4);
    line(u + a, y + 17, u - a, tip, '3', 3);
    box(u - a - 1, tip, 'C', 3, 3);
  }
  box(x - 9, y - 22, '2', 18, 29);
  box(x - 15, y - 18, '2', 30, 25);
  box(x - 19, y - 13, '2', 38, 20);
  box(x - 22, y - 6, '1', 44, 15);
  box(x - 8, y - 21, '4', 16, 5);
  box(x - 13, y - 17, '3', 26, 17);
  box(x - 17, y - 12, '3', 34, 17);
  box(x - 20, y - 5, '3', 40, 10);
  for (let j = -2; j <= 2; j++)
    box(x + 8 * j - 3, y + 6, '4', 6, 4 + wave(2, j / 4) * 2);
  star(x - 8, y - 14, 'C');
  star(x + 23, y + 8 - phase * 26, 'C');
}
export function seaCreature(g: Drawing, actor: Actor, m: Motion) {
  const { box, line } = g;
  const { x, y, gaze, blink, success } = m;
  const crab = actor.body === 'Claws';
  const jelly = actor.body === 'Volt';
  if (crab) claws(g, m);
  else if (jelly) volt(g, m);
  else inky(g, m);
  const eyeY = y + (crab ? -13 : jelly ? -5 : -2);
  for (const s of [-1, 1]) {
    const u = x + s * (crab ? 10 : 9) + gaze;
    if (blink) box(u - 3, eyeY, 'k', 7, 2);
    else if (success > 0.4) {
      line(u - 3, eyeY, u, eyeY - 3, 'k', 2);
      line(u, eyeY - 3, u + 3, eyeY, 'k', 2);
    } else {
      box(u - 3, eyeY - 4, 'k', 6, 9);
      box(u - 2, eyeY - 3, 'w', 2, 3);
    }
    box(x + s * 14 - 3, y + (jelly ? 2 : 5), 'p', 6, 2);
  }
  box(x - 2, y + (crab || jelly ? 0 : 4), 'k', 4, 3);
  if (actor.seed % 2) g.star(x + 9, y + (crab ? 0 : -12));
}
