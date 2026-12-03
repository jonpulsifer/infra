import { z } from 'zod';
import { digestSchema as digest } from '../../domain/digest.ts';

export const BUILD_REPORT_MARKER = 'kthx-engine-result';

export const LEGACY_BUILD_REPORT_MARKER = 'spindrift-result';

const REPORT_PREFIXES = [BUILD_REPORT_MARKER, LEGACY_BUILD_REPORT_MARKER].map(
  (marker) => `${marker} `,
);

export const buildReportSchema = z
  .object({
    bundleDigest: z.string().trim().min(1),
    digest,
    refs: z.array(z.string().trim().min(1)).min(1),
    baseDigest: digest.nullable(),
    statement: z.unknown().optional(),
    buildkitProvenanceRef: z.string().trim().min(1).optional(),
    sbomRef: z.string().trim().min(1).optional(),
  })
  .strict();

export type BuildReport = z.infer<typeof buildReportSchema>;

export function encodeBuildReport(report: BuildReport): string {
  return `${BUILD_REPORT_MARKER} ${btoa(JSON.stringify(report))}`;
}

export function parseBuildReport(log: string): BuildReport | null {
  for (const line of log.split('\n').reverse()) {
    const prefix = REPORT_PREFIXES.find((p) => line.includes(p));
    if (prefix === undefined) continue;
    const at = line.indexOf(prefix);
    const payload = line.slice(at + prefix.length).trim();
    if (payload === '') continue;

    let decoded: unknown;
    try {
      decoded = JSON.parse(atob(payload));
    } catch {
      continue;
    }
    const parsed = buildReportSchema.safeParse(decoded);
    if (parsed.success) return parsed.data;
  }
  return null;
}
