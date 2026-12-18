import { expect, spyOn, test } from 'bun:test';
import { Children, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentVersionsPanel } from '../../src/web/views/mate/agent-versions.tsx';
import type {
  AgentDefinition,
  AgentVersions,
} from '../../src/web/views/mate/lib/types.ts';

const draft: AgentDefinition = {
  prompt: 'Current instructions',
  tools: null,
  skills: null,
  repositories: [],
  setup: '',
  persona: 'Current persona',
};
const { persona: _persona, ...snapshot } = draft;
const definition = { ...snapshot, prompt: 'Old instructions', tools: [] };
const at = Date.UTC(2026, 11, 1, 12);
const version = (revision: number): AgentVersions['history'][number] => ({
  revision,
  label: `Saved version ${revision}.`,
  kind: revision % 2 ? 'published' : 'draft',
  actor: 'agent manager',
  at,
  definition,
});

const render = (history: AgentVersions['history']) =>
  renderToStaticMarkup(
    <AgentVersionsPanel
      versions={{ revision: 23, history }}
      draft={draft}
      restore={() => {}}
      disabled={false}
    />,
  );

test('shows only the newest 20 versions, with kind, actor and timestamp', () => {
  const history = Array.from({ length: 23 }, (_, index) => version(index + 1));
  const markup = render(history);
  expect([...(markup.match(/Saved version \d+\./g) ?? [])]).toEqual(
    Array.from({ length: 20 }, (_, index) => `Saved version ${23 - index}.`),
  );
  expect(history[0]?.revision).toBe(1);
  expect(markup).toContain('Published · Revision 23 · agent manager');
  expect(markup).toContain('Draft · Revision 22 · agent manager');
  expect(markup).toContain(`dateTime="${new Date(at).toISOString()}"`);
});

test('shows before and after values in a collapsed comparison', () => {
  const markup = render([version(1)]);
  expect(markup).toContain('<details class=');
  expect(markup).not.toContain('<details open');
  expect(markup).toContain('3 fields changed');
  for (const text of [
    'Current draft',
    'This version',
    'Current instructions',
    'Old instructions',
    'Not set',
    'null',
    '[]',
  ]) {
    expect(markup).toContain(text);
  }
  expect(render([{ ...version(1), definition: draft }])).toContain(
    'Matches the current draft.',
  );
  expect(render([])).toContain('No versions yet.');
});

function restoreButton(
  node: ReactNode,
): { disabled: boolean; onClick: () => void } | undefined {
  for (const child of Children.toArray(node)) {
    if (
      !isValidElement<{
        children?: ReactNode;
        disabled: boolean;
        onClick: () => void;
      }>(child)
    )
      continue;
    if (child.type === 'button') return child.props;
    const button = restoreButton(child.props.children);
    if (button) return button;
  }
}

test('restores the selected definition only after confirmation and when enabled', () => {
  const restored: AgentDefinition[] = [];
  const browser = { confirm: (_message: string) => false };
  const confirm = spyOn(browser, 'confirm');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: browser,
  });
  try {
    const button = (disabled: boolean, entry = version(1)) =>
      restoreButton(
        AgentVersionsPanel({
          versions: { revision: 1, history: [entry] },
          draft,
          restore: (selected) => restored.push(selected),
          disabled,
        }),
      );
    expect(button(true)?.disabled).toBe(true);
    button(true)?.onClick();
    expect(button(false, { ...version(1), definition: draft })?.disabled).toBe(
      true,
    );
    expect(confirm).not.toHaveBeenCalled();
    button(false)?.onClick();
    expect(restored).toEqual([]);
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining('does not publish'),
    );
    confirm.mockReturnValue(true);
    button(false)?.onClick();
    expect(restored).toEqual([definition]);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
