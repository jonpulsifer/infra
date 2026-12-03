import type {
  InstallationManifest,
  TargetAdapter,
} from '../../config/manifest.schema.ts';
import {
  sharedServicesOf,
  terraformRootOf,
} from '../../config/manifest.schema.ts';
import type {
  AnyPrerequisite,
  DeclaredVessel,
  Remediation,
  RemediationSubject,
} from '../../domain/remediation.ts';
import { remediationFor } from '../../domain/remediation.ts';
import type { VesselLocation } from '../../domain/vessel.ts';

export interface SurfaceFacts {
  readonly connection: {
    readonly adapter: TargetAdapter;
    readonly region?: string;
  } | null;
}

export interface BoundaryFacts {
  readonly name: string;
  readonly location: VesselLocation | null;
  readonly surfaces: readonly SurfaceFacts[];
}

export function federatedPrincipal(
  manifest: InstallationManifest,
): string | null {
  const url = manifest.cloud.federation?.impersonationUrl;
  if (!url) return null;
  const account = /\/serviceAccounts\/([^/:]+)/.exec(url);
  return account === null ? null : `serviceAccount:${account[1]}`;
}

function observedRegion(boundary: BoundaryFacts): string | null {
  for (const surface of boundary.surfaces) {
    const region = surface.connection?.region;
    if (region !== undefined && region !== '') return region;
  }
  return null;
}

export function remediationSubject(
  manifest: InstallationManifest,
  boundary: BoundaryFacts,
  adapter: TargetAdapter | null,
): RemediationSubject {
  const location = boundary.location;
  const isHome = boundary.name === manifest.installation.homeVessel;
  return {
    vessel: boundary.name,
    project:
      location !== null && location.kind === 'gcp-project'
        ? location.project
        : null,
    terraformRoot: terraformRootOf(manifest, boundary.name),
    adapter,
    principal: federatedPrincipal(manifest),
    region: observedRegion(boundary),
    sourceBucket: isHome ? sharedServicesOf(manifest).sourceBucket : null,
    declared: declaredProjects(manifest),
  };
}

function declaredProjects(
  manifest: InstallationManifest,
): readonly DeclaredVessel[] {
  return manifest.vessels.flatMap((vessel) =>
    vessel.kind === 'gcp-project' && vessel.location !== undefined
      ? [
          {
            name: vessel.name,
            project: vessel.location.project,
            terraformRoot: vessel.terraformRoot ?? null,
          },
        ]
      : [],
  );
}

interface ChecklistRow {
  readonly name: AnyPrerequisite;
  readonly met: boolean;
  readonly assessed?: boolean;
  readonly consumer?: string;
}

export function withRemediations<T extends ChecklistRow>(
  items: readonly T[],
  subject: RemediationSubject,
): readonly (T & { readonly remediation?: Remediation })[] {
  return items.map((item) =>
    item.met ? item : { ...item, remediation: remediationFor(item, subject) },
  );
}
