import { expect, test } from 'bun:test';
import {
  readPosition,
  visiblePosition,
} from '../../../src/web/views/mate/reading-position.tsx';

function viewport(scrollTop: number) {
  const top = 80;
  return {
    scrollTop,
    clientHeight: 300,
    scrollHeight: 900,
    getBoundingClientRect: () => ({ top }),
    querySelectorAll: () =>
      ['load-earlier', 'one', 'two', 'three'].map((messageId, i) => ({
        dataset: { messageId },
        getBoundingClientRect: () => ({
          top: top + i * 200 - scrollTop,
          bottom: top + i * 200 + 180 - scrollTop,
        }),
      })),
  } as unknown as HTMLDivElement;
}
test('restore a partial message or the next message after a gap, never a paging control', () => {
  expect(visiblePosition(viewport(0))).toEqual({ id: 'one', offset: 200 });
  expect(visiblePosition(viewport(345))).toEqual({ id: 'one', offset: -145 });
  expect(visiblePosition(viewport(390))).toEqual({ id: 'two', offset: 10 });
  expect(visiblePosition(viewport(600))).toBeNull();
});
test('reading position survives serialization and ignores broken storage', () => {
  const saved = visiblePosition(viewport(421));
  expect(readPosition(JSON.stringify(saved))).toEqual(saved);
  expect(readPosition('broken')).toBeNull();
  expect(readPosition('{"id":"two","offset":null}')).toBeNull();
});
