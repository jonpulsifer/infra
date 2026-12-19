import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  areaFor,
  changedFields,
  Inspector,
  searchSettings,
} from '../../src/web/views/mate/agent-inspector.tsx';
import type { AgentDefinition } from '../../src/web/views/mate/lib/types.ts';

const draft: AgentDefinition = {
  prompt: 'private draft text',
  tools: null,
  skills: null,
  repositories: [],
  setup: '',
  communication: { decisionMarker: false },
};
const settings = {
  routing: {
    label: 'Model routing',
    description: 'Which model',
    options: [{ value: 'fast', label: 'Fast', description: 'Parent fallback' }],
  },
  'communication.decisionMarker': {
    label: 'Decision marker',
    description: 'A cue',
    defaultValue: 'true',
  },
  prompt: { label: 'Instructions', description: 'Task details' },
};
test('search uses option help, section and setting name across the catalogue', () => {
  expect(searchSettings(settings, '  FALLBACK delegation  ')).toEqual([
    'routing',
  ]);
  expect(searchSettings(settings, 'nothing')).toEqual([]);
  expect(areaFor('communication.progress')).toEqual('Communication');
  expect(areaFor('maxTurns')).toEqual('Delegation');
});
test('inspector distinguishes explicit false from defaults without echoing instruction text', () => {
  const render = (definition: AgentDefinition) =>
    renderToStaticMarkup(
      <Inspector
        settings={settings}
        draft={definition}
        area="Communication"
        field="communication.decisionMarker"
        choose={() => {}}
      />,
    );
  expect(render(draft)).toContain('Agent setting · false');
  expect(render({ ...draft, communication: undefined })).toContain(
    'Default · true',
  );
  expect(
    renderToStaticMarkup(
      <Inspector
        settings={settings}
        draft={draft}
        area="Identity"
        field="prompt"
        choose={() => {}}
      />,
    ),
  ).not.toContain(draft.prompt);
});
test('draft changes include cleared fields and distinguish empty grants from inheritance', () => {
  expect(
    changedFields(draft, { ...draft, communication: undefined, tools: [] }),
  ).toEqual(['tools', 'communication']);
  expect(changedFields(draft, structuredClone(draft))).toEqual([]);
});

test('published ceiling is not session access', () => {
  const render = (eligible: boolean) =>
    renderToStaticMarkup(
      <Inspector
        settings={settings}
        area="Identity"
        field="prompt"
        choose={() => {}}
        draft={draft}
        permissions={{ ceiling: ['GitHub'], eligible, effective: [] }}
      />,
    );
  expect(render(false)).toContain('Grant ceiling: GitHub');
  expect(render(false)).toContain('Not eligible');
  expect(render(false)).not.toContain('After deployment checks');
  expect(render(true)).toContain('After deployment checks: None');
});
