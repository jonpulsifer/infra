import { describe, expect, test } from 'bun:test';
import { parseSitePreview } from '../../server/preview.ts';

describe('parseSitePreview', () => {
  test('extracts title and meta description', () => {
    const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <title>Keep the Lights On</title>
  <meta name="description" content="How folly survives a WAN drop.">
</head>
<body><h1>Hello</h1></body>
</html>`;
    expect(parseSitePreview(html)).toEqual({
      title: 'Keep the Lights On',
      description: 'How folly survives a WAN drop.',
    });
  });

  test('prefers meta description over og:description and falls back cleanly', () => {
    const both = `
      <meta property="og:description" content="OG blurb">
      <meta name="description" content="Meta blurb">
    `;
    expect(parseSitePreview(both).description).toBe('Meta blurb');

    const ogOnly = `<meta property='og:description' content='Only OG blurb'>`;
    expect(parseSitePreview(ogOnly).description).toBe('Only OG blurb');
  });

  test('handles reversed attributes, single quotes, and case insensitivity', () => {
    const html = `
      <TITLE data-x="1">  Mixed   Case\nTitle  </TITLE>
      <META content='Desc with reversed attrs' NAME='Description'>
    `;
    expect(parseSitePreview(html)).toEqual({
      title: 'Mixed Case Title',
      description: 'Desc with reversed attrs',
    });
  });

  test('decodes HTML entities and collapses whitespace', () => {
    const html = `
      <title>AT&amp;T &lt;Lab&gt; &quot;Notes&quot; &#39;26&#x27; &mdash; &#8212; &#x2022;</title>
      <meta name="description" content="A &amp; B&#x20;with&nbsp;&nbsp;spaces &apos;ok&apos;">
    `;
    expect(parseSitePreview(html)).toEqual({
      title: 'AT&T <Lab> "Notes" \'26\' &mdash; — •',
      description: "A & B with spaces 'ok'",
    });
  });

  test('caps title at 120 chars and description at 240 chars', () => {
    const longTitle = 't'.repeat(160);
    const longDesc = 'd'.repeat(300);
    const parsed = parseSitePreview(
      `<title>${longTitle}</title><meta name="description" content="${longDesc}">`,
    );
    expect(parsed.title?.length).toBe(120);
    expect(parsed.title?.endsWith('…')).toBe(true);
    expect(parsed.description?.length).toBe(240);
    expect(parsed.description?.endsWith('…')).toBe(true);
  });

  test('ignores title and meta tags inside script or style blocks', () => {
    const html = `
      <style>/* <title>Not a title</title> */</style>
      <script>const s = '<title>Fake</title><meta name="description" content="Nope">';</script>
      <title>Real Title</title>
    `;
    expect(parseSitePreview(html)).toEqual({
      title: 'Real Title',
      description: null,
    });
  });

  test('returns null when tags are missing or empty', () => {
    expect(parseSitePreview('<!doctype html><h1>hi</h1>')).toEqual({
      title: null,
      description: null,
    });
    expect(
      parseSitePreview(
        '<title>   </title><meta name="description" content="">',
      ),
    ).toEqual({
      title: null,
      description: null,
    });
  });

  test('stops scanning past 32 KiB', () => {
    const padding = 'x'.repeat(33_000);
    const html = `<!doctype html><body>${padding}<title>Too Late</title></body>`;
    expect(parseSitePreview(html)).toEqual({
      title: null,
      description: null,
    });
  });
});
