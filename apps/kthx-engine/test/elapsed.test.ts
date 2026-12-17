import { expect, test } from 'bun:test';
import { elapsedSince } from '../src/domain/elapsed.ts';

test('compact ages use whole minutes, hours and days', () => {
  const start = new Date(0);
  for (const [minutes, label] of [
    [0, 'now'],
    [5, '5m'],
    [720, '12h'],
    [1440, '1d'],
  ] as const) {
    expect(elapsedSince(start, new Date(minutes * 60000), true)).toBe(label);
  }
  expect(elapsedSince(start, new Date(60000))).toBe('1m ago');
});
