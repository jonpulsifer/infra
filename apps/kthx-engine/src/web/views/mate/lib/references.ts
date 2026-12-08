export type Reference = {
  href: string;
  provider: 'kthx' | 'ChatGPT' | 'Gemini';
  label: string;
};

export function classifyReference(input: string): Reference | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    return null;
  }
  const { hostname, href } = url;
  if (/^[a-z0-9-]+\.kthx\.dev$/.test(hostname)) {
    return {
      provider: 'kthx',
      href,
      label: hostname.split('.')[0] ?? hostname,
    };
  }
  if (hostname === 'chatgpt.com') {
    return { provider: 'ChatGPT', href, label: 'ChatGPT reference' };
  }
  if (hostname === 'gemini.google.com') {
    return { provider: 'Gemini', href, label: 'Gemini reference' };
  }
  return null;
}

export function messageReferences(text: string): Reference[] {
  const references = new Map<string, Reference>();
  const prose = text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`/g, '');
  for (const match of prose.matchAll(/https:\/\/[^\s<>"'`\]]+/gi)) {
    let href = match[0].replace(/[.,;:!?]+$/, '');
    if (href.endsWith(')')) {
      const unmatched = href.split(')').length - href.split('(').length;
      const trailing = href.length - href.replace(/\)+$/, '').length;
      if (unmatched > 0) href = href.slice(0, -Math.min(unmatched, trailing));
    }
    const ref = classifyReference(href);
    if (ref) references.set(ref.href, ref);
  }
  return [...references.values()];
}
