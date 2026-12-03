const DIGEST_LENGTH = 7;

export interface WorkloadNameParts {
  readonly app: string;
  readonly component: string;
}

export function workloadName(parts: WorkloadNameParts, limit: number): string {
  const full = `${parts.app}-${parts.component}`;
  if (full.length <= limit) return full;

  const hash = new Bun.CryptoHasher('sha256').update(full).digest('hex');
  const kept = Math.max(1, limit - DIGEST_LENGTH - 1);
  return `${full.slice(0, kept)}-${hash.slice(0, DIGEST_LENGTH)}`;
}

const DNS_HANDLE_LIMIT = 253;

export function dnsHandleFor(app: string, component: string): string {
  return workloadName({ app, component }, DNS_HANDLE_LIMIT);
}
