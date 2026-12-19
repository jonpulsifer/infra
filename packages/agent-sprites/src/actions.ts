import { toolFor } from './recipe.ts';
import type { Actor, Drawing, Motion } from './render.ts';

type Point = readonly [number, number];
function mix(a: number, b: number, k: number) {
  return a + (b - a) * k;
}
function reach(from: Point, to: Point, k: number): Point {
  return [mix(from[0], to[0], k), mix(from[1], to[1], k)];
}
function sleeve({ line }: Drawing, m: Motion, side: number, [u, v]: Point) {
  const { x, y } = m;

  const shoulder = x + side * 13;
  const elbow = mix(shoulder, u, 0.5) + side * 2;
  const bend = mix(y + 10, v, 0.5) + 3;
  for (const [width, c] of [
    [8, 'k'],
    [6, '2'],
  ] as const) {
    line(shoulder, y + 10, elbow, bend, c, width);
    line(elbow, bend, u, v, c, width);
  }
}
function grip({ box }: Drawing, actor: Actor, [u, v]: Point) {
  if (actor.body === 'Claws') {
    box(u - 6, v - 4, 'k', 12, 8);
    box(u - 4, v - 7, 'k', 8, 4);
    box(u - 4, v - 2, '1', 8, 5);
    box(u - 6, v - 4, '2', 12, 6);
    box(u - 5, v - 4, '3', 10, 5);
    box(u - 6, v - 8, '3', 4, 6);
    box(u + 2, v - 7, '3', 4, 5);
    box(u - 5, v - 8, '4', 2, 4);
    box(u - 2, v - 4, '1', 4, 2);
  } else {
    const color =
      actor.body === 'Pirate'
        ? 'T'
        : actor.body === 'Bones'
          ? 'w'
          : actor.body === 'Rust'
            ? 's'
            : '3';
    box(u - 3, v - 3, color, 6, 6);
    box(u - 2, v - 2, 'w', 2, 2);
  }
}
function longTool(g: Drawing, m: Motion, shovel: boolean, rest: Point) {
  const { work, wave, phase } = m;
  const lift = Math.max(0, -wave());
  const top = reach(
    rest,
    shovel ? [32 + wave() * 3, 34 + wave() * 5] : [30 + wave(2) * 5, 32],
    work,
  );
  const angle = shovel
    ? 0.28 + work * (0.18 + lift * 0.84)
    : 0.25 + work * wave(2) * 0.42;
  const along = (d: number): Point => [
    top[0] + Math.sin(angle) * d,
    top[1] + Math.cos(angle) * d,
  ];
  const length = mix(11, shovel ? 20 : 21, work);
  const [u, v] = along(length);
  const draw = () => {
    g.line(...along(-5), u, v, 'k', 5);
    g.line(...along(-5), u, v, 'Y', 3);
    if (shovel) {
      g.line(...along(length - 3), u, v, 'k', 10);
      g.line(...along(length - 3), u, v, 's', 8);
      g.line(u, v, ...along(length + 3), 'w', 4);
      g.box(top[0] - 4, top[1] - 6, 'Y', 8, 3);
      if (work > 0.5) {
        g.box(40, 58, 'B', 19, 3);
        g.box(49, 55, 'm', 7, 3);
        if (phase > 0.26 && phase < 0.71) g.box(u - 4, v - 4, 'm', 8, 4);
        if (phase >= 0.71) {
          const k = (phase - 0.71) / 0.29;
          g.box(52 + 5 * k, 36 + 18 * k * k, 'm', 5, 4);
          g.box(49 + k * 9, 34 + 21 * k * k, 'R', 2, 2);
        }
      }
    } else {
      g.box(u - 4, v - 4, 'o', 9, 7);
      g.box(u - 5, v + 2, 'Y', 11, 3);
      for (let j = -2; j <= 2; j++) g.box(u + j * 2, v + 4, 'y', 1, 3);
      if (work > 0.5) g.star(u + wave(2) * 9, v);
    }
  };
  return { top, lower: along(length * 0.56), draw };
}
function desk(g: Drawing, m: Motion, keys: boolean) {
  const { work, phase } = m;
  const u = mix(m.x + 15, 16, work);
  const v = mix(m.y + 13, 46, work);
  const w = Math.round(mix(11, 30, work));
  if (keys) {
    g.tile(u, v + 2, w, 8, 'w');
    for (let j = 2; j < w; j += 4) g.box(u + j, v + 2, 'k', 2, 5);
    g.box(u + Math.floor(phase * w), v + 7, 'r', 2, 3);
    if (work > 0.5) g.stamp(48, 38 - phase * 20, 'GGG/G../G../G../GG.', 2);
  } else {
    const h = Math.round(mix(8, 14, work));
    g.tile(u, v, w, h, 'n');
    g.box(u + 2, v + 2, 'k', w - 4, h - 3);
    for (let j = 0; j < (work > 0.5 ? 3 : 1); j++)
      g.box(
        u + 3,
        v + 3 + j * 3,
        'Gpb'[j]!,
        2 + Math.floor(((phase * 3 + j * 0.3) % 1) * (w - 7)),
        2,
      );
    g.box(u - 2, v + h, 's', w + 4, 2);
  }
}
export function act(g: Drawing, actor: Actor, m: Motion) {
  const { x, y, wave, work, phase } = m;
  const tool = toolFor(actor.role);
  const spread = actor.body === 'Claws' ? 20 : 17;
  const rest = (side: number): Point => [
    Math.min(49, x + spread * side),
    Math.min(
      44,
      Math.max(20, y + 13 + wave(2, side * 0.15) * 2 - m.success * 16),
    ),
  ];
  let left = reach(rest(-1), [x - 15, y + 3], m.listen + m.think);
  let right = rest(1);
  const pulse = wave(2) * work;
  let equipment: (() => void) | undefined;
  const { line, box, stamp, star, tile } = g;
  if (tool === 'laptop' || tool === 'keys') {
    left = reach(left, [23, 44 + wave(6) * 3], work);
    right = reach(right, [39, 44 - wave(6) * 3], work);
  } else if (tool === 'shovel' || tool === 'broom') {
    const { top, lower, draw } = longTool(g, m, tool === 'shovel', right);
    equipment = draw;
    left = reach(left, top, work);
    right = lower;
  } else {
    right = reach(
      right,
      tool === 'spyglass'
        ? [x + 1, y - 3 + wave() * 2]
        : [x + 14, y + 10 + wave(2) * 4],
      work,
    );
    const [u, v] = right;
    if (tool === 'spyglass') left = reach(left, [u - 7, v + 3], work);
    if (tool === 'palette') left = reach(left, [u - 12, v + 6], work);
    if (tool === 'cable') left = reach(left, [x - 7, y + 10], work);
    equipment = () => {
      switch (tool) {
        case 'spyglass': {
          const end = u + 6 + work * 14;
          line(u - 6, v, end, v, 'k', 8);
          line(u - 6, v, end, v, 'y', 6);
          box(end - 2, v - 5, 'Y', 4, 10);
          box(end + 2, v - 3, 'C', 2, 6);
          break;
        }
        case 'wrench': {
          const a = u + pulse * 9;
          const b = v - 11 + work * Math.abs(pulse) * 3;
          line(u, v + 5, a, b, 'd', 5);
          line(u, v + 5, a, b, 'w', 2);
          stamp(a - 5, b - 6, 's...s/s...s/sssss/.sss.', 2);
          if (pulse > 0.7) star(a + 5, b - 5);
          break;
        }
        case 'wand': {
          const a = u + 4 + pulse * 6;
          const b = v - 14;
          line(u - 2, v + 5, a, b, 'o', 3);
          star(a, b);
          star(a, b - 3, '4');
          if (work > 0.4) star(a - 7, b - 12 * phase, 'C');
          break;
        }
        case 'flask':
          tile(u - 2, v - 10, 5, 8, 's');
          tile(u - 6, v - 6, 13, 12, 'C');
          box(u - 5, v - 2 - pulse * 2, 't', 11, 7 + pulse * 2);
          box(u - 4, v - 4, 'w', 2, 3);
          if (work > 0.4)
            for (let i = 0; i < 3; i++)
              box(
                u + wave(2, i / 3) * 4,
                v - 13 - ((phase + i / 3) % 1) * 14,
                'G',
                3,
                3,
              );
          break;
        case 'deck':
          tile(u - 5, v - 15, 11, 18, 'n');
          box(u - 3, v - 13, 'k', 7, 13);
          box(u - 2, v - 12 + work * phase * 9, 'G', 5, 2);
          box(u + 2, v, 'Y', 2, 2);
          break;
        case 'palette':
          tile(u - 7, v - 6, 14, 14, 'e');
          for (let i = 0; i < 4; i++)
            box(
              u - 5 + (i % 2) * 7,
              v - 4 + Math.floor(i / 2) * 6,
              'rbGy'[i]!,
              4,
              4,
            );
          line(...left, left[0] + 7, left[1] - 10 + pulse * 5, 'y', 3);
          box(left[0] + 6, left[1] - 11 + pulse * 5, 'r', 3, 4);
          break;
        case 'pan': {
          const a = u + 3;
          const b = v + 2;
          line(u - 5, v, a, b, 'd', 3);
          tile(a - 2, b, 11, 4, 'i');
          box(a, b - 3 - Math.max(0, pulse) * 13, 'Y', 7, 3);
          break;
        }
        case 'cable':
          line(...left, x, y + 23, 'b', 3);
          line(x, y + 23, u, v, 'b', 3);
          tile(u - 3, v - 9, 7, 9, 's');
          box(u - 2, v - 11, 'Y', 5, 3);
          box(u - 2, v - 6, pulse > 0 ? 'G' : 'r', 4, 2);
          break;
      }
    };
  }
  sleeve(g, m, -1, left);
  sleeve(g, m, 1, right);
  equipment?.();
  grip(g, actor, left);
  grip(g, actor, right);
  if (tool === 'laptop' || tool === 'keys') desk(g, m, tool === 'keys');
}
