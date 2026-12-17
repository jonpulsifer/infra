import { expect, test } from 'bun:test';
import {
  automaticSprite,
  bodies,
  defaultSprite,
  preset,
  roles,
} from '../src/recipe.ts';
import { fps, frame, frames, palette, size } from '../src/render.ts';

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

test('the original workshop idle and work loops stay pixel-identical', () => {
  const hash = new Bun.CryptoHasher('sha256');
  for (const role of roles)
    for (const pose of ['idle', 'work'] as const)
      for (let tick = 0; tick < frames; tick++)
        hash.update(frame(preset(role), pose, tick));
  expect(hash.digest('hex')).toBe(
    '79a025ae724601d74ba86572b50f3abe05224dec44a3f20e6303718909a65a45',
  );
});

test('Arcade has a distinct silhouette per class and animated poses', () => {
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
