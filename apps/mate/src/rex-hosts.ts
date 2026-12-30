import { z } from 'zod';
import { type RexHosts as Config, resolveRexTargets } from './web-rex.ts';

export const RexHosts = z
  .array(
    z.strictObject({
      name: z.string().regex(/^[a-zA-Z0-9][\w-]{0,62}$/),
      host: z.string().min(1).max(253),
      platform: z.enum(['Linux', 'Windows', 'macOS']),
      enabled: z.boolean(),
      isDefault: z.boolean(),
    }),
  )
  .max(64)
  .refine(
    (rows) =>
      new Set(rows.map((r) => r.name.toLowerCase())).size === rows.length &&
      new Set(rows.map((r) => r.host)).size === rows.length &&
      rows.filter((r) => r.isDefault).length ===
        Number(rows.some((r) => r.enabled)) &&
      rows.every((r) => !r.isDefault || r.enabled),
  );
export type RexRows = z.infer<typeof RexHosts>;
export function registry(config: Config, saved?: RexRows | null) {
  const initial: RexRows = resolveRexTargets(config).map(
    ({ id, label, host }) => ({
      name: label,
      host,
      enabled: true,
      isDefault: id === 'rex',
      platform: id === 'tallboy' ? 'Windows' : 'Linux',
    }),
  );
  const approved = initial.map((r) => r.host);
  const rows = (saved ?? initial).filter((r) => approved.includes(r.host));
  return { approved, rows };
}
export function fleetHosts(config: Config, saved?: RexRows | null) {
  const { rows } = registry(config, saved);
  return resolveRexTargets(config)
    .filter(
      (t) => !t.tls && rows.some((row) => row.host === t.host && row.enabled),
    )
    .map((t) => t.host);
}
export function resolveRex(rows: RexRows, target?: string) {
  return rows.find(
    (r) =>
      r.enabled && (target ? r.name.toLowerCase() === target : r.isDefault),
  )?.host;
}
