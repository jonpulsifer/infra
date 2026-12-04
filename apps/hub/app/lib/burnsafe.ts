export const BURNSAFE_URL = 'https://novascotia.ca/burnsafe/';

export type BurnRestriction = {
  county: string;
  level: string;
  label: string;
  updated?: string;
};

const LABELS: Record<string, string> = {
  burn: 'Burn 2 pm – 8 am',
  restricted: 'Burn 7 pm – 8 am',
  'no-burn': 'No burning',
};

const ROW =
  /<tr id="([\w-]+)-County">[\s\S]*?<td class="status-([\w-]+)">[\s\S]*?<p>([\s\S]*?)<\/p>/g;
const UPDATED = /Last updated:\s*([^<]+?)\s*</;

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

export function parseBurnSafe(html: string): Map<string, BurnRestriction> {
  const updated = html.match(UPDATED)?.[1];
  const counties = new Map<string, BurnRestriction>();
  for (const [, id, level, description] of html.matchAll(ROW)) {
    const county = id.replaceAll('-', ' ');
    counties.set(county, {
      county,
      level,
      label: LABELS[level] ?? tidy(description),
      ...(updated && { updated: tidy(updated) }),
    });
  }
  return counties;
}

export function parseCountyMap(value: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const pair of value.split(',')) {
    const [station, county] = pair.split('=').map((s) => s.trim());
    const id = Number(station);
    if (!county || !Number.isFinite(id)) continue;
    map.set(id, county.replace(/[\s-]+County$/i, '').replaceAll('-', ' '));
  }
  return map;
}
