import { expect, test } from 'bun:test';
import { ApiError } from '../../../src/web/views/mate/lib/api.ts';
import { reconnectDelay } from '../../../src/web/views/mate/lib/connect.ts';

test('Crew backs off only for transient startup failures', () => {
  for (const status of [0, 502, 503, 504])
    expect(
      [0, 1, 2, 3, 4].map((n) => reconnectDelay(new ApiError(status, ''), n)),
    ).toEqual([1000, 2000, 4000, 8000, null]);
  for (const status of [401, 403, 404, 429, 500])
    expect(reconnectDelay(new ApiError(status, ''), 0)).toBeNull();
});
