import { expect, test } from 'bun:test';
import {
  automaticSprite,
  bodies,
  cast,
  defaultSprite,
  inkys,
  persona,
  preset,
  resolveSprite,
  roles,
} from '../src/recipe.ts';
import {
  blend,
  fps,
  frame,
  frames,
  palette,
  poses,
  size,
} from '../src/render.ts';

test('defaults keep Inky and select a class by specialty without sharing seeds', () => {
  expect(defaultSprite('inky')).toBe('inky');
  expect(defaultSprite('lab-operator', 'Default', true)).toBe('inky');
  expect(automaticSprite('helper', 'Music producer').role).toBe('Music Maker');
  const reviewer = automaticSprite('reviewer');
  expect(reviewer.role).toBe('Alchemist');
  expect(reviewer).toEqual(automaticSprite('reviewer'));
  expect(reviewer.seed).not.toBe(automaticSprite('reviewer-two').seed);
});

test('each preset animates in two seconds using the workshop palette and transparent background', () => {
  expect(frames).toBe(2 * fps);
  expect(palette.length).toBe(32);
  for (const role of roles) {
    const recipe = preset(role);
    const idle = frame(recipe);
    expect(idle.length).toBe(size * size);
    expect(idle[0]).toBe(0);
    expect(idle).toEqual(frame(recipe, 'idle', frames));
    expect(idle).not.toEqual(frame(recipe, 'idle', 12));
    const actions = new Set<string>();
    for (let t = 0; t < frames; t++) {
      const pixels = frame(recipe, 'work', t);
      expect(pixels.every((i) => i < palette.length)).toBeTrue();
      actions.add(Buffer.from(pixels).toString('base64'));
    }
    expect(actions.size).toBeGreaterThan(3);
    for (const body of bodies) {
      const variation = { ...recipe, body, seed: 219638 };
      expect(frame(variation)).toEqual(
        frame(JSON.parse(JSON.stringify(variation))),
      );
    }
  }
});

test('the nautical workshop idle and work loops stay pixel-identical', () => {
  const hash = new Bun.CryptoHasher('sha256');
  for (const role of roles)
    for (const pose of ['idle', 'work'] as const)
      for (let tick = 0; tick < frames; tick++)
        hash.update(frame(preset(role), pose, tick));
  expect(hash.digest('hex')).toBe(
    '16f4facfd57de3064e6d6e768a8c72e3e40a8f1e101e1c8d1757df22b513dd9d',
  );
});

test('legacy Arcade recipes retain distinct tools and animated poses as Volt', () => {
  const shapes = new Set<string>();
  for (const role of roles) {
    const recipe = { ...preset(role), body: 'Arcade' as const };
    const idle = frame(recipe);
    shapes.add(idle.map((pixel) => Number(pixel !== 0)).join(''));
    expect(idle).not.toEqual(frame(recipe, 'idle', 12));
    expect(idle).not.toEqual(frame(recipe, 'work'));
    expect(idle).not.toEqual(frame({ ...recipe, seed: 1 }));
  }
  expect(shapes.size).toBe(roles.length);
});

test('Pirate variants animate and retain their chosen colors', () => {
  for (const role of roles) {
    const recipe = {
      ...preset(role),
      body: 'Pirate' as const,
      color: 'Sky' as const,
    };
    const idle = frame(recipe);
    expect(idle).not.toEqual(frame({ ...recipe, color: 'Mint' }));
    expect(idle).not.toEqual(frame({ ...recipe, seed: 1 }));
    expect(idle).not.toEqual(frame(recipe, 'idle', 12));
    expect(frame(recipe, 'work', 6)).not.toEqual(frame(recipe, 'idle', 6));
  }
});

test('only the six nautical personas render, even for existing saved settings', () => {
  expect(cast).toEqual(['Inky', 'Claws', 'Volt', 'Pirate', 'Rust', 'Bones']);
  for (const old of inkys) expect(resolveSprite(old).body).toBe('Inky');
  for (const role of roles) {
    expect(cast.some((body) => body === preset(role).body)).toBeTrue();
    for (const body of bodies) {
      const old = { ...preset(role), body, color: 'Gold' as const, seed: 432 };
      const next = resolveSprite(old);
      expect(cast).toContain(next.body);
      expect(next).toMatchObject({ color: 'Gold', role, seed: 432 });
      expect(frame(next)).toEqual(frame(old));
    }
  }
});
test('each persona moves at chat size in every state and blends through interruptions', () => {
  for (const body of cast) {
    const sprite = persona(body);
    for (const pose of poses) {
      const small = new Set<string>();
      for (let tick = 0; tick < frames; tick += 5) {
        const pixels = frame(sprite, pose, tick);
        small.add(
          Buffer.from(
            pixels.filter(
              (_, i) => i % 2 === 1 && Math.floor(i / size) % 2 === 1,
            ),
          ).toString('base64'),
        );
      }
      expect(small.size).toBeGreaterThan(3);
    }
    const idle = blend('idle');
    const halfway = blend('work', idle, 0.5);
    expect(frame(sprite, blend('work', idle, 0))).toEqual(frame(sprite));
    expect(frame(sprite, halfway)).not.toEqual(frame(sprite));
    expect(frame(sprite, halfway)).not.toEqual(frame(sprite, 'work'));
    expect(frame(sprite, blend('wait', halfway, 0))).toEqual(
      frame(sprite, halfway),
    );
    expect(frame(sprite, blend('wait', halfway, 1))).toEqual(
      frame(sprite, 'wait'),
    );
  }
});
