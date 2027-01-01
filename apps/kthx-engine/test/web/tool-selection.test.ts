import { expect, test } from 'bun:test';
import {
  inheritedTools,
  publicationChoice,
  publishTool,
  toggleTool,
} from '../../src/web/views/mate/lib/tool-selection.ts';

test('only the installation owner can explicitly grant publication, including scoped agents', () => {
  for (const scoped of [false, true]) {
    expect(publicationChoice(undefined, 'owner', scoped, [])).toBeUndefined();
    expect(publicationChoice(true, 'owner', scoped, [])).toEqual({
      name: 'radio_publish',
      disabled: false,
    });
  }
  expect(publicationChoice(true, 'member', false, [])).toBeUndefined();
});

test('defaults and tier catalogues never grant publication; toggling preserves other tools', () => {
  const inherited = inheritedTools(['read', publishTool, 'weather_*']);
  expect(inherited).toEqual(['read', 'weather_*']);
  const granted = toggleTool(inherited, publishTool, true);
  expect(granted).toEqual(['read', 'weather_*', 'radio_publish']);
  expect(toggleTool(granted, publishTool, false)).toEqual(inherited);
});

test('unconfigured or conflicting grants can be removed but not added', () => {
  expect(publicationChoice(false, 'owner', false, [])?.disabled).toBe(true);
  expect(publicationChoice(false, 'owner', true, [publishTool])?.disabled).toBe(
    false,
  );
  expect(
    publicationChoice(true, 'owner', true, ['radio_folly'])?.disabled,
  ).toBe(true);
});
