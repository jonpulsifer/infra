import { expect, test } from 'bun:test';
import { pirate } from '../src/pirate.ts';
import { preset, roles } from '../src/recipe.ts';
import { type Drawing, frame, frames, size } from '../src/render.ts';

function pirateWithSharedHat(role: (typeof roles)[number]) {
  return {
    ...preset(role),
    body: 'Pirate' as const,
    seed: (3 - (roles.indexOf(role) % 3)) % 3,
  };
}

function smallSilhouette(pixels: Uint8Array) {
  const shape: number[] = [];
  for (let y = 11; y < 28; y++)
    for (let x = 0; x < 28; x++) {
      const sourceX = Math.floor(((x + 0.5) * size) / 28);
      const sourceY = Math.floor(((y + 0.5) * size) / 28);
      shape.push(Number(pixels[sourceY * size + sourceX] !== 0));
    }
  return shape.join('');
}

test('all pirate roles have distinct silhouettes below the hat at 28px', () => {
  for (const [pose, tick] of [
    ['idle', 0],
    ['work', 6],
    ['work', 18],
  ] as const) {
    const shapes = roles.map((role) =>
      smallSilhouette(frame(pirateWithSharedHat(role), pose, tick)),
    );
    expect(new Set(shapes).size).toBe(roles.length);
  }
});

test('each tool and its gripping hand move together through pirate work ticks', () => {
  for (const role of roles) {
    const recipe = pirateWithSharedHat(role);
    function draw(work: boolean, action: number) {
      const rows: [number, number, string][] = [];
      const hands: [number, number][] = [];
      const drawing = {
        stamp: (x, y, row) => rows.push([x, y, row]),
        box: (x, y) => hands.push([x, y]),
        flush: () => {},
      } satisfies Pick<Drawing, 'stamp' | 'box' | 'flush'>;
      pirate(drawing, recipe, { work, action, wave: () => 0, blink: false });
      return { rows, grip: hands.at(-1)! };
    }
    const idle = draw(false, 1);
    expect(idle.rows.length).toBeGreaterThan(4);
    const [x, y] = idle.grip;
    for (const action of [-1, 1]) {
      const delta = (x < size / 2 ? 2 : -2) * action;
      const work = draw(true, action);
      expect(work.grip).toEqual([x, y + delta]);
      expect(work.rows).toEqual(
        idle.rows.map(([x, y, row]) => [x, y + delta, row]),
      );
    }
    expect(frame(recipe, 'idle', 12)).not.toEqual(frame(recipe));
    expect(frame(recipe, 'work', frames + 6)).toEqual(frame(recipe, 'work', 6));
  }
});
