import { z } from 'zod';
import type { TargetAdapter } from '../../config/manifest.schema.ts';
import { KINDS_BY_ADAPTER } from '../../domain/capabilities.ts';
import { auth, componentKind, reach } from '../../domain/creation-draft.ts';
import type { ComponentKind, Reach } from '../../domain/desired-state.ts';
import { coreMintsCanonical, type DnsZones } from '../../domain/naming.ts';
import {
  DEFAULT_PLATFORM,
  type Exclusion,
  placementTargetOf,
  resolvePlacement,
} from '../../domain/placement.ts';
import { deriveVesselHealth, vesselRolesOf } from '../../domain/vessel.ts';
import { type Command, ok } from '../types.ts';
import type {
  PrerequisiteRowView,
  TargetListItem,
  TargetOptionView,
  VesselListItem,
} from '../views.ts';

export const listTargetsInput = z.object({
  kind: componentKind.optional(),
  reach: reach.optional(),
  auth: auth.optional(),
});
export type ListTargetsInput = z.infer<typeof listTargetsInput>;

function canonicalBoundary(
  adapter: TargetAdapter,
  zones: DnsZones,
  reaches: readonly Reach[] | null,
): string | null {
  if (!coreMintsCanonical(adapter)) return null;
  const served = zones.filter((zone) =>
    zone.reaches.some((reach) => reaches?.includes(reach) ?? true),
  );
  if (served.length === 0) return null;
  return served
    .map((zone) =>
      zone.reaches.length === 1
        ? `*.${zone.name} (${zone.reaches[0]})`
        : `*.${zone.name}`,
    )
    .join(' · ');
}

function checklistView(
  items: readonly {
    readonly name: PrerequisiteRowView['name'];
    readonly met: boolean;
    readonly detail?: string;
  }[],
): readonly PrerequisiteRowView[] {
  return items.map((item) => ({
    name: item.name,
    met: item.met,
    ...(item.detail === undefined ? {} : { detail: item.detail }),
  }));
}

export interface ListTargetsResult {
  readonly targets: readonly TargetListItem[];
  readonly options: readonly TargetOptionView[];
  readonly vessels: readonly VesselListItem[];
}

export const listTargets: Command<ListTargetsInput, ListTargetsResult> = async (
  input,
  context,
) => {
  const allTargets = await context.db.query.targets.findMany({
    with: { vessel: true },
    orderBy: (targets, { asc }) => [asc(targets.rank)],
  });

  const requirements =
    input.kind === undefined ||
    input.reach === undefined ||
    input.auth === undefined
      ? null
      : { kind: input.kind, reach: input.reach, auth: input.auth };

  const targetsList: TargetListItem[] = [];
  const optionsList: TargetOptionView[] = [];

  for (const target of allTargets) {
    const kinds: ComponentKind[] = [...KINDS_BY_ADAPTER[target.adapter]];

    const canonical = canonicalBoundary(
      target.adapter,
      context.manifest.dns.zones,
      target.reaches,
    );

    const prereqFailures = target.prerequisites
      ?.filter((p) => !p.met && p.detail)
      .map((p) => p.detail!);

    targetsList.push({
      id: target.id,
      vessel: target.vessel.name,
      adapter: target.adapter,
      rank: target.rank,
      health: target.health,
      prerequisiteFailures:
        prereqFailures && prereqFailures.length > 0
          ? prereqFailures
          : undefined,
      prerequisites: checklistView(target.prerequisites ?? []),
      kinds,
      canonical,
      status: target.status,
      configured: target.connection !== null,
      inspectedAt: target.inspectedAt?.toISOString() ?? null,
      vesselRoles: vesselRolesOf(context.manifest, target.vessel.name),
    });

    const isConnected = target.status === 'connected';
    const isHealthy = target.health === 'healthy';

    if (requirements === null) {
      continue;
    }
    if (isConnected && isHealthy) {
      const placementTarget = placementTargetOf(target, {
        artifactTypes:
          context.adapters.deploy(target.adapter)?.artifactTypes ?? null,
        manifest: context.manifest,
      });

      const placement = resolvePlacement([placementTarget], {
        ...requirements,
        platform: DEFAULT_PLATFORM,
        registries: context.manifest.supplyChain.registry,
        resources: {},
        gpu: false,
        persistence: false,
        datastores: [],
        secretStore: context.manifest.secretStore.adapter,
      });

      if (placement.candidates.length > 0) {
        const candidate = placement.candidates[0]!;
        optionsList.push({
          targetId: target.id,
          vessel: target.vessel.name,
          adapter: target.adapter,
          rank: target.rank,
          candidate: true,
          artifactType: candidate.artifactType,
          canonical,
          reasons: [],
          detail: [],
        });
      } else {
        const excluded = placement.nonCandidates[0]!;
        optionsList.push({
          targetId: target.id,
          vessel: target.vessel.name,
          adapter: target.adapter,
          rank: target.rank,
          candidate: false,
          artifactType: null,
          canonical,
          reasons: excluded.reasons,
          detail: excluded.detail,
        });
      }
    } else {
      const reasons: Exclusion[] = [];
      const detail: string[] = [];
      if (!isConnected) {
        reasons.push('TARGET_DISCONNECTED' as unknown as Exclusion);
        detail.push('Target is disconnected');
      }
      if (!isHealthy) {
        reasons.push('UNHEALTHY');
        const prereqFailures = target.prerequisites
          ?.filter((p) => !p.met && p.detail)
          .map((p) => p.detail!);
        if (prereqFailures && prereqFailures.length > 0) {
          detail.push(...prereqFailures);
        } else {
          detail.push('Target health checklist failed');
        }
      }

      optionsList.push({
        targetId: target.id,
        vessel: target.vessel.name,
        adapter: target.adapter,
        rank: target.rank,
        candidate: false,
        artifactType: null,
        canonical,
        reasons,
        detail,
      });
    }
  }

  const vesselRows = await context.db.query.vessels.findMany({
    orderBy: (vessels, { asc }) => [asc(vessels.createdAt), asc(vessels.name)],
  });

  return ok({
    targets: targetsList,
    options: optionsList,
    vessels: vesselRows.map((vessel) => {
      const roles = vesselRolesOf(context.manifest, vessel.name);
      const prerequisites = vessel.prerequisites ?? [];
      return {
        name: vessel.name,
        kind: vessel.kind,
        roles,
        health: deriveVesselHealth(prerequisites, vessel.kind, roles),
        prerequisites: checklistView(prerequisites),
        inspectedAt: vessel.inspectedAt?.toISOString() ?? null,
        discovery: vessel.discovery,
      };
    }),
  });
};
