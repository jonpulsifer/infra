import { expect, test } from 'bun:test';
import {
  linkedSetting,
  linksForReview,
} from '../../src/web/views/mate/lib/agent-link-status.ts';
import type { AgentDefinition } from '../../src/web/views/mate/lib/types.ts';

const definition: AgentDefinition = {
  prompt: 'First',
  tools: null,
  skills: null,
  setup: '',
  repositories: [],
};
const pinned: AgentDefinition = {
  ...definition,
  links: { instructions: { source: 'source', base: { prompt: 'First' } } },
};
const source = { id: 'source', mode: 'interactive', tools: [], definition };
const consumer = { ...source, id: 'target', definition: pinned };
test('review badges track source drift and deletion, not local overrides', () => {
  expect(
    linksForReview([
      source,
      { ...consumer, definition: { ...pinned, prompt: 'Local' } },
    ]).size,
  ).toBe(0);
  expect([...linksForReview([consumer])]).toEqual(['target']);
  expect([
    ...linksForReview([
      consumer,
      { ...source, definition: { ...definition, prompt: 'Next' } },
    ]),
  ]).toEqual(['target']);
});
test('inspector identifies a pinned field, a local override and an unrelated setting', () => {
  expect(linkedSetting('prompt', pinned)).toEqual({
    source: 'source',
    overridden: false,
  });
  expect(linkedSetting('persona', { ...pinned, persona: 'Local' })).toEqual({
    source: 'source',
    overridden: true,
  });
  expect(linkedSetting('tools', pinned)).toBeUndefined();
});
