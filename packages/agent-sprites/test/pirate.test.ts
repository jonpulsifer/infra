import { expect, test } from 'bun:test';

import { preset, roles } from '../src/recipe.ts';
import { frame, frames, palette, size } from '../src/render.ts';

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

test('work grips follow each tool through its stroke, including the shovel and typing hands', () => {
  const hand = palette.indexOf('#ffbf88');
  for (const role of roles) {
    const recipe = pirateWithSharedHat(role);
    const positions = new Set<string>();
    for (let tick = 0; tick < frames; tick += 3) {
      const pixels = frame(recipe, 'work', tick);
      const wave = (n = 1) => Math.sin(2 * Math.PI * n * (tick / frames));
      const y = Math.max(
        27,
        29 +
          Math.round(
            1.5 * Math.sin(2 * Math.PI * (tick / frames + recipe.seed / 11)) +
              wave(3),
          ),
      );
      const grip = (x: number, y: number) => {
        const pair = [Math.round(x), Math.round(y)];
        positions.add(pair.join(','));
        expect(pixels[pair[1]! * size + pair[0]!]).toBe(hand);
      };
      if (role === 'Coder' || role === 'Music Maker') {
        grip(23, Math.min(44, 44 + 3 * wave(6)));
        grip(39, Math.min(44, 44 - 3 * wave(6)));
      } else if (role === 'Gardener' || role === 'Cleaner') {
        const shovel = role === 'Gardener';
        const x = shovel ? 32 + 3 * wave() : 30 + 5 * wave(2);
        const y = shovel ? 34 + 5 * wave() : 32;
        const angle = shovel
          ? 0.46 + Math.max(0, -wave()) * 0.84
          : 0.25 + 0.42 * wave(2);
        const d = (shovel ? 20 : 21) * 0.56;
        grip(x, y);
        grip(x + Math.sin(angle) * d, y + Math.cos(angle) * d);
      } else if (role === 'Astronaut') grip(31, y - 3 + wave() * 2);
      else grip(44, y + 10 + wave(2) * 4);
    }
    expect(positions.size).toBeGreaterThan(3);
    expect(frame(recipe, 'idle', 12)).not.toEqual(frame(recipe));
    expect(frame(recipe, 'work', frames + 6)).toEqual(frame(recipe, 'work', 6));
  }
});
