import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageResponse } from '../../src/web/ui/ai-elements/message.tsx';
import { resolveLanguage } from '../../src/web/ui/ai-elements/syntax.tsx';

const languages = [
  { id: 'typescript', aliases: ['TypeScript', 'ts'], extensions: ['.ts'] },
  { id: 'dockerfile', filenames: ['Dockerfile'] },
];

test('chat forwards the fence language and renders the source safely before loading', () => {
  const html = renderToStaticMarkup(
    <MessageResponse>{'```TS\nconst tag = "<img>";\n```'}</MessageResponse>,
  );
  expect(html).toContain('data-language="TS"');
  expect(html).toContain('&lt;img&gt;');
  expect(html).not.toContain('<img>');
});

test('resolves fence aliases and workbench filenames using the Monaco language registry', () => {
  expect(resolveLanguage(languages, 'TS', undefined)).toBe('typescript');
  expect(resolveLanguage(languages, undefined, 'src/app.TS')).toBe(
    'typescript',
  );
  expect(resolveLanguage(languages, undefined, 'containers/Dockerfile')).toBe(
    'dockerfile',
  );
  expect(
    resolveLanguage(languages, 'unknown-language', undefined),
  ).toBeUndefined();
});
