import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScopedMemory } from '../../src/web/views/mate/scoped-memory.tsx';

test('members see a separate private memory editor without shared selectors', () => {
  const page = renderToStaticMarkup(<ScopedMemory superAdmin={false} />);
  expect(page).toContain('My private memory');
  expect(page).not.toContain('Agent memory');
  expect(page).not.toContain('Workflow memory');
  expect(page).toContain('textarea');
  expect(page).toContain('disabled');
});

test('superadmins can choose shared scopes without a selector for other users', () => {
  const page = renderToStaticMarkup(<ScopedMemory superAdmin />);
  expect(page).toContain('Agent memory');
  expect(page).toContain('Workflow memory');
  expect(page.match(/<option/g)).toHaveLength(3);
});
