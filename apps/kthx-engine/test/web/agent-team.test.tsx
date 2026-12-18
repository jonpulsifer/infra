import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentTeam } from '../../src/web/views/mate/agent-team.tsx';
import type {
  AgentCatalogue,
  AgentDefinition,
} from '../../src/web/views/mate/lib/types.ts';

const definition: AgentDefinition = {
  prompt: '',
  tools: null,
  skills: null,
  repositories: [],
  setup: '',
};

const agent: AgentCatalogue['agents'][number] = {
  id: 'parent',
  mode: 'interactive',
  definition,
  tools: [],
  peerOptions: [
    { id: 'reviewer', roles: ['review', 'inspect'] },
    { id: 'auditor', roles: ['audit'] },
    { id: 'blocked', roles: [], reason: 'No shared workspace access.' },
  ],
};

function markup(teammates?: string[]) {
  return renderToStaticMarkup(
    <AgentTeam
      agent={agent}
      agents={[
        agent,
        ...['reviewer', 'auditor', 'blocked'].map((id) => ({ ...agent, id })),
      ]}
      draft={{ ...definition, teammates }}
      change={() => {
        throw new Error('Rendering must not change the draft');
      }}
    />,
  );
}

test('legacy mode shows effective roles and automatic eligibility for new peers', () => {
  const html = markup();
  expect(html).toContain('new agents can become available automatically');
  expect(html).toContain('Keep only current eligible peers');
  expect(html).toContain('Effective roles: review, inspect');
  expect(html).toContain('Unavailable: No shared workspace access.');
});

test('an empty allowlist turns off named peers without turning off ordinary roles', () => {
  const html = markup([]);
  expect(html).toContain('Named peers are off.');
  expect(html).toContain('does not affect ordinary subagent roles');
  expect(html).toContain('Allow any eligible peer');
  expect(html).toContain('Eligible roles if selected: review, inspect');
  expect(html).not.toContain('Effective roles:');
});

test('a subset shows only selected eligible roles as effective, and preserves missing peers', () => {
  const html = markup(['reviewer', 'missing']);
  expect(html).toContain('Only selected peers are allowed.');
  expect(html).toContain('Effective roles: review, inspect');
  expect(html).toContain('Eligible roles if selected: audit');
  expect(html).toContain('Unavailable: Missing from the roster.');
  expect(html.match(/<input[^>]* checked=""/g)).toHaveLength(2);
});
