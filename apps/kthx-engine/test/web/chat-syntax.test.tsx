import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageResponse } from '../../src/web/ui/ai-elements/message.tsx';

test('chat highlights tagged fences without rendering the source as HTML', () => {
  const html = renderToStaticMarkup(
    <MessageResponse>{'```TS\nconst tag = "<img>";\n```'}</MessageResponse>,
  );
  expect(html).toContain('class="token keyword">const</span>');
  expect(html).toContain('&lt;img&gt;');
  expect(html).not.toContain('<img>');
});

test.each(['', 'unknown-language'])(
  'chat leaves %j fences readable without highlighting',
  (language) => {
    const html = renderToStaticMarkup(
      <MessageResponse>{`\`\`\`${language}\nconst x = 1;\n\`\`\``}</MessageResponse>,
    );
    expect(html).toContain('const x = 1;');
    expect(html).not.toContain('class="token');
  },
);
