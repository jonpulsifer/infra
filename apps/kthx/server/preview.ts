export interface SitePreview {
  readonly title: string | null;
  readonly description: string | null;
}

const MAX_HTML_CHARS = 32_768;
const MAX_TITLE_CHARS = 120;
const MAX_DESCRIPTION_CHARS = 240;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(raw: string): string {
  return raw.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (match, body: string) => {
      const lower = body.toLowerCase();
      if (lower.startsWith('#x')) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (lower.startsWith('#')) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return NAMED_ENTITIES[lower] ?? match;
    },
  );
}

function clean(raw: string | undefined, max: number): string | null {
  if (raw === undefined) return null;
  const text = decodeEntities(raw).replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function attributesOf(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const pattern =
    /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const hit of tag.matchAll(pattern)) {
    const key = hit[1]?.toLowerCase();
    if (!key || key === 'meta') continue;
    const value = hit[2] ?? hit[3] ?? hit[4] ?? '';
    attrs.set(key, value);
  }
  return attrs;
}

export function parseSitePreview(html: string): SitePreview {
  const head = html
    .slice(0, MAX_HTML_CHARS)
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?(?:<\/style>|$)/gi, '');

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  const title = clean(titleMatch?.[1], MAX_TITLE_CHARS);

  let metaDesc: string | null = null;
  let ogDesc: string | null = null;
  for (const hit of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributesOf(hit[0]);
    const content = clean(attrs.get('content'), MAX_DESCRIPTION_CHARS);
    if (content === null) continue;
    const name = attrs.get('name')?.trim().toLowerCase();
    const property = attrs.get('property')?.trim().toLowerCase();
    if (name === 'description' && metaDesc === null) {
      metaDesc = content;
    } else if (property === 'og:description' && ogDesc === null) {
      ogDesc = content;
    }
  }

  return {
    title,
    description: metaDesc ?? ogDesc,
  };
}
