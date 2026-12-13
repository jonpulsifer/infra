export const DEFAULT_IDENTITY_DOMAIN = 'kthx.dev';

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

export function normalizeIdentityDomain(raw?: string | null): string {
  const cleaned = raw?.trim().toLowerCase() ?? '';
  if (!cleaned || !DOMAIN_RE.test(cleaned)) return DEFAULT_IDENTITY_DOMAIN;
  return cleaned;
}

export function slugifyIdentityPart(raw: string, fallback = 'agent'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return cleaned || fallback;
}

export function agentEmail(
  agentId: string,
  domain = DEFAULT_IDENTITY_DOMAIN,
): string {
  const part = slugifyIdentityPart(agentId, 'agent');
  const stem = part.endsWith('-agent')
    ? part.slice(0, -'-agent'.length) || 'agent'
    : part;
  return `${stem}-agent@${normalizeIdentityDomain(domain)}`;
}

export function automationSlug(input: {
  readonly slug?: string | null;
  readonly name?: string | null;
  readonly id?: string | null;
}): string {
  if (input.slug && input.slug.trim() !== '') {
    return slugifyIdentityPart(input.slug, 'automation');
  }
  if (input.name && input.name.trim() !== '') {
    return slugifyIdentityPart(input.name, 'automation');
  }
  if (input.id && input.id.trim() !== '') {
    return slugifyIdentityPart(input.id, 'automation');
  }
  return 'automation';
}

export function automationEmail(
  slugOrInput:
    | string
    | {
        readonly slug?: string | null;
        readonly name?: string | null;
        readonly id?: string | null;
      },
  domain = DEFAULT_IDENTITY_DOMAIN,
): string {
  const rawSlug =
    typeof slugOrInput === 'string'
      ? slugifyIdentityPart(slugOrInput, 'automation')
      : automationSlug(slugOrInput);
  const stem = rawSlug.startsWith('automation-')
    ? rawSlug
    : `automation-${rawSlug}`;
  return `${stem}-agent@${normalizeIdentityDomain(domain)}`;
}

export interface ResolvedTurnIdentity {
  readonly kind: 'human' | 'agent';
  readonly email: string;
  readonly displayName: string;
  readonly agentId?: string;
  readonly automationSlug?: string;
  readonly createdByHuman?: string;
}

export function resolveTurnIdentity(opts: {
  readonly domain?: string | null;
  readonly agentId?: string | null;
  readonly agentName?: string | null;
  readonly automation?: {
    readonly id?: string;
    readonly slug?: string | null;
    readonly name?: string | null;
  } | null;
  readonly humanLogin?: string | null;
  readonly humanName?: string | null;
}): ResolvedTurnIdentity {
  const domain = normalizeIdentityDomain(opts.domain);
  const humanLogin = opts.humanLogin?.trim().toLowerCase() || null;

  if (opts.automation) {
    const slug = automationSlug(opts.automation);
    const email = automationEmail(slug, domain);
    return {
      kind: 'agent',
      email,
      displayName: opts.automation.name?.trim() || slug,
      ...(opts.agentId ? { agentId: opts.agentId } : {}),
      automationSlug: slug,
      ...(humanLogin ? { createdByHuman: humanLogin } : {}),
    };
  }

  if (opts.agentId && opts.agentId.trim() !== '') {
    const email = agentEmail(opts.agentId, domain);
    return {
      kind: 'agent',
      email,
      displayName: opts.agentName?.trim() || opts.agentId,
      agentId: opts.agentId.trim(),
      ...(humanLogin ? { createdByHuman: humanLogin } : {}),
    };
  }

  return {
    kind: 'human',
    email: humanLogin ?? `human@${domain}`,
    displayName: opts.humanName?.trim() || humanLogin || 'Human',
  };
}
