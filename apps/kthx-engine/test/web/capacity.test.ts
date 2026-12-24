import { expect, test } from 'bun:test';
import { pressure } from '../../src/web/views/operations/capacity.tsx';

test('capacity warns before saturation and prioritizes actual waits', () => {
  expect(pressure({ used: 3, cap: 5, queued: 0 })).toBe(0);
  expect(pressure({ used: 4, cap: 5, queued: 0 })).toBe(1);
  expect(pressure({ used: 5, cap: 5, queued: 0 })).toBe(2);
  expect(pressure({ used: 9, cap: null, queued: 0 })).toBe(0);
  expect(pressure({ used: 5, cap: 5, queued: 1 })).toBe(3);
});
