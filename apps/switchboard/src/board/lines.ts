export interface LinePlan {
  readonly line: string;
  readonly trunk: string | null;
  readonly account: string | null;
  readonly screened: boolean;
}

interface Section {
  vars: Map<string, string>;
  account?: string;
}

function stripComment(line: string): string {
  const match = /(^|[^\\]);/.exec(line);
  return (
    match ? line.slice(0, match.index + (match[1] ?? '').length) : line
  ).trim();
}

export function parseLinePlan(text: string): LinePlan[] {
  const sections = new Map<string, Section>();
  let current: Section | undefined;
  for (const raw of text.split('\n')) {
    const line = stripComment(raw);
    if (!line) continue;
    const header = /^\[([^\]]+)\]/.exec(line);
    if (header) {
      const name = header[1] as string;
      current = sections.get(name) ?? { vars: new Map() };
      sections.set(name, current);
      continue;
    }
    if (!current) continue;
    const setVar = /^set_var\s*=>?\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (setVar) {
      current.vars.set(setVar[1] as string, (setVar[2] as string).trim());
      continue;
    }
    const clientUri = /^client_uri\s*=>?\s*sips?:([^@;\s]+)@/.exec(line);
    if (clientUri) current.account = clientUri[1];
  }
  const plans: LinePlan[] = [];
  for (const [name, section] of sections) {
    const trunk = section.vars.get('TRUNK');
    if (trunk === undefined) continue;
    const trunkSection = sections.get(trunk);
    plans.push({
      line: name,
      trunk: trunk || null,
      account: trunkSection?.account ?? null,
      screened: trunkSection?.vars.get('SCREEN') === 'yes',
    });
  }
  return plans.sort((a, b) =>
    a.line.localeCompare(b.line, 'en', { numeric: true }),
  );
}
