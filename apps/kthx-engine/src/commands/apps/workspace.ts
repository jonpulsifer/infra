import { z } from 'zod';
import type {
  Blame,
  FailureReason,
  JobRuns,
} from '../../adapters/deploy/contract.ts';
import type { TargetAdapter } from '../../config/manifest.schema.ts';
import { artifactSummary } from '../../domain/artifact-name.ts';
import { runsNothingOn } from '../../domain/capabilities.ts';
import type { ComponentKind, Reach } from '../../domain/desired-state.ts';
import { elapsedSince } from '../../domain/elapsed.ts';
import {
  componentCanonical,
  coreMintsCanonical,
  type DnsZones,
  servesNetwork,
  vanity,
  zoneFor,
  zoneServes,
  zonesServing,
} from '../../domain/naming.ts';
import {
  datastoreVesselLabel,
  deployTargetOf,
  hasTargetConnection,
  hasVesselLocation,
  type TargetConnection,
  targetLabel,
  targetRowLabel,
} from '../../domain/target.ts';
import type { VesselLocation } from '../../domain/vessel.ts';
import { buildEvidence } from '../builds/evidence.ts';
import { buildRouteFor } from '../builds/route.ts';
import { configuredKeys } from '../config/set.ts';
import { principalLabels } from '../principals.ts';
import { type Command, type CommandContext, failed, ok } from '../types.ts';
import type {
  ActivityEntry,
  AppDomainView,
  AppLockView,
  BuildRouteOptionView,
  ComponentView,
  DatastoreView,
  DeployPhase,
  Diagnosis,
  DriftView,
  PrerequisiteRowView,
  Runtime,
  WorkspaceSourceView,
  WorkspaceView,
} from '../views.ts';
import { namesUnder, type Placement, placementsFor } from './names.ts';

export const getAppWorkspaceInput = z.object({
  name: z.string().min(1),
  component: z.string().min(1).optional(),
});
export type GetAppWorkspaceInput = z.infer<typeof getAppWorkspaceInput>;

export const getAppWorkspace: Command<
  GetAppWorkspaceInput,
  { workspace: WorkspaceView }
> = async (input, context) => {
  const isUuid = z.string().uuid().safeParse(input.name).success;
  const app = await context.db.query.apps.findFirst({
    where: (apps, { eq, or }) =>
      isUuid
        ? or(eq(apps.name, input.name), eq(apps.id, input.name))
        : eq(apps.name, input.name),
    with: {
      repository: true,
      components: {
        orderBy: (comps, { asc }) => [asc(comps.createdAt)],
        with: {
          deploys: {
            orderBy: (deploys, { desc }) => [desc(deploys.createdAt)],
            limit: 1,
            with: {
              target: { with: { vessel: true } },
              build: true,
            },
          },
          builds: {
            orderBy: (builds, { desc }) => [desc(builds.createdAt)],
            limit: 1,
          },
          placedTarget: { with: { vessel: true } },
          desiredTargets: { with: { target: { with: { vessel: true } } } },
        },
      },
      datastores: {
        with: {
          vessel: true,
        },
      },
    },
  });

  if (!app) {
    return failed('NOT_FOUND', `App '${input.name}' not found`);
  }

  const unattachedDatastores = await context.db.query.datastores.findMany({
    where: (ds, { isNull }) => isNull(ds.appId),
    with: {
      vessel: true,
    },
  });

  const selected =
    input.component === undefined
      ? app.components[0]
      : app.components.find((comp) => comp.name === input.component);

  if (input.component !== undefined && selected === undefined) {
    return failed(
      'NOT_FOUND',
      `App '${app.name}' has no Component '${input.component}'`,
    );
  }

  const latestDeploy = selected?.deploys[0];
  const latestTarget = latestDeploy?.target;
  const workspaceTarget = selected?.placedTarget ?? undefined;

  const now = context.clock.now();

  const components: ComponentView[] = app.components.map((comp) => {
    const deploy = comp.deploys[0];
    const build = deploy?.build ?? comp.builds[0];
    const placed = deploy?.target;

    return {
      id: comp.id,
      name: comp.name,
      kind: comp.kind,
      phase: phaseFor(deploy?.phase, build?.status),
      artifact: artifactSummary(build),
      reach: comp.reach,
      auth: comp.auth,
      ...(placed === undefined ? {} : { target: targetRowLabel(placed) }),
      serving: comp.desiredTargets
        .map((pair) => ({
          targetId: pair.targetId,
          label: targetRowLabel(pair.target),
        }))
        .sort((left, right) => left.label.localeCompare(right.label)),
      ...(deploy?.url == null || deploy.url === ''
        ? {}
        : { url: deploy.url, urlLive: deploy.phase === 'LIVE' }),
      ...(deploy === undefined
        ? {}
        : { when: elapsedSince(deploy.createdAt, now) }),
    };
  });

  const datastoresMap = new Map<string, DatastoreView>();

  for (const ds of [...app.datastores, ...unattachedDatastores]) {
    datastoresMap.set(ds.id, {
      id: ds.id,
      name: ds.name,
      engine: ds.engine,
      provenance: ds.provenance,
      attachedTo:
        ds.appId === null ? null : (app.components[0]?.name ?? app.name),
      target: datastoreVesselLabel(ds.vessel),
      phase: ds.phase,
      ...(ds.detail === null ? {} : { detail: ds.detail }),
    });
  }

  const configKeys =
    selected && workspaceTarget
      ? await configuredKeys(context.db, selected.id, workspaceTarget.id)
      : [];

  const events = await context.db.query.attemptEvents.findMany({
    where: (ev, { eq, and, isNull }) =>
      and(
        eq(ev.appId, app.id),
        eq(ev.eventType, 'status'),
        isNull(ev.resource),
      ),
    orderBy: (ev, { desc }) => [desc(ev.id)],
    limit: 10,
  });

  const desiredDeployByPair = new Map<string, number | null>();
  for (const comp of app.components) {
    for (const pair of comp.desiredTargets) {
      desiredDeployByPair.set(
        `${comp.id}@${pair.targetId}`,
        pair.desiredDeployId,
      );
    }
  }

  const eventDeployIds = events
    .map((ev) => ev.deployId)
    .filter((id): id is number => id !== null);
  const eventDeploys =
    eventDeployIds.length === 0
      ? []
      : await context.db.query.deploys.findMany({
          where: (deploys, { inArray }) => inArray(deploys.id, eventDeployIds),
          columns: { id: true, componentId: true, targetId: true, phase: true },
        });
  const eventDeploysById = new Map(eventDeploys.map((row) => [row.id, row]));

  const activity: ActivityEntry[] = [];
  if (events.length > 0) {
    for (const ev of events) {
      const release =
        ev.deployId === null ? undefined : eventDeploysById.get(ev.deployId);
      const superseded =
        release !== undefined && isSuperseded(release, desiredDeployByPair);
      activity.push({
        kind: ev.attemptKind,
        title: checkpointTitle(
          ev.attemptKind,
          ev.phase,
          ev.deployId,
          ev.buildId,
          superseded,
        ),
        detail: ev.resource ?? ev.reason ?? '',
        when: elapsedSince(ev.createdAt, now),
        status: ev.reason
          ? 'failed'
          : superseded
            ? 'info'
            : ev.phase === 'LIVE' || ev.phase === 'SUCCEEDED'
              ? 'ok'
              : 'info',
        deployId: ev.deployId,
        buildId: ev.buildId,
      });
    }
  } else if (latestDeploy) {
    const superseded = isSuperseded(latestDeploy, desiredDeployByPair);
    activity.push({
      kind: 'deploy',
      title: `Deploy ${latestDeploy.id} ${
        latestDeploy.faultyAt
          ? 'faulty'
          : superseded
            ? 'superseded'
            : latestDeploy.phase.toLowerCase()
      }`,
      detail: latestDeploy.detail ?? `Target: ${targetRowLabel(latestTarget)}`,
      when: elapsedSince(latestDeploy.createdAt, now),
      status: latestDeploy.faultyAt
        ? 'failed'
        : latestDeploy.phase === 'LIVE'
          ? superseded
            ? 'info'
            : 'ok'
          : latestDeploy.phase === 'FAILED'
            ? 'failed'
            : 'info',
      deployId: latestDeploy.id,
      buildId: latestDeploy.buildId,
    });
  } else if (selected?.builds[0]) {
    const build = selected.builds[0];
    activity.push({
      kind: 'build',
      title: `Build ${build.id} ${build.status.toLowerCase()}`,
      detail: build.commit,
      when: elapsedSince(build.createdAt, now),
      status:
        build.status === 'SUCCEEDED'
          ? 'ok'
          : build.status === 'FAILED'
            ? 'failed'
            : 'info',
      deployId: null,
      buildId: build.id,
    });
  }

  const domain = domainOf(
    app.name,
    app.components,
    await placementsFor(context.db, app.id),
    context.manifest.dns.zones,
  );
  const selectedDomain = domain.components.find(
    (one) => one.componentId === selected?.id,
  );

  const url =
    latestDeploy?.url ??
    (selected?.kind === 'job' ? '' : (selectedDomain?.vanity ?? ''));

  let runtime: Runtime;
  if (
    selected?.kind === 'website' &&
    latestTarget !== undefined &&
    latestTarget !== null &&
    runsNothingOn(latestTarget.adapter)
  ) {
    runtime = {
      kind: 'none',
      because: 'Static files are served by the Target.',
    };
  } else if (selected?.kind === 'job') {
    runtime = await executionsOf(
      context,
      selected.id,
      latestDeploy ?? null,
      now,
    );
  } else if (selected && latestTarget) {
    runtime = {
      kind: 'stream',
      componentId: selected.id,
      targetId: latestTarget.id,
      lines: [],
      reach: reachOf(latestTarget.discovery?.logHistorySeconds ?? 0),
    };
  } else {
    runtime = {
      kind: 'none',
      because: 'No runtime has been deployed yet.',
    };
  }

  const diagnosis: Diagnosis | null =
    latestDeploy &&
    (latestDeploy.phase === 'FAILED' || latestDeploy.faultyAt !== null) &&
    latestDeploy.reason
      ? {
          reason: latestDeploy.reason as FailureReason,
          blame: (latestDeploy.blame ?? null) as Blame | null,
          detail: latestDeploy.detail ?? 'Deploy failed',
          evidence: evidenceOf(latestDeploy.debug),
        }
      : null;

  const drift: DriftView | null =
    latestDeploy?.driftedAt == null
      ? null
      : {
          since: elapsedSince(latestDeploy.driftedAt, now),
          at: latestDeploy.driftedAt.toISOString(),
          observedDigest: latestDeploy.observedDigest,
          detail: latestDeploy.driftDetail,
        };

  const unmetPrerequisites: readonly PrerequisiteRowView[] = (
    workspaceTarget?.prerequisites ?? []
  )
    .filter((row) => !row.met)
    .map((row) => ({
      name: row.name,
      met: false,
      ...(row.detail === undefined ? {} : { detail: row.detail }),
    }));

  const buildRoute = app.sourceKind === 'repo' ? app.buildRoute : null;

  const buildRouteOptions: readonly BuildRouteOptionView[] =
    app.sourceKind === 'repo' && workspaceTarget
      ? (await buildRouteFor(workspaceTarget.id, context)).candidates.map(
          (candidate) => ({
            name: candidate.route,
            adapter:
              context.manifest.build.routes.find(
                (route) => route.name === candidate.route,
              )?.adapter ?? null,
            level: candidate.level,
            eligible: candidate.eligible,
            reason: candidate.reason,
          }),
        )
      : [];

  const lock: AppLockView | null =
    app.lockReason === null || app.lockedAt === null
      ? null
      : {
          reason: app.lockReason,
          by:
            (await principalLabels(context.db, [app.lockedBy]))(app.lockedBy) ??
            'unknown',
          since: elapsedSince(app.lockedAt, now),
          at: app.lockedAt.toISOString(),
        };

  const commitOf = (ref: string | undefined) => ref?.split('#')[0] ?? null;
  const servingCommit = commitOf(latestDeploy?.build.commit);
  const newestBuild = selected?.builds[0];
  const source: WorkspaceSourceView | null =
    app.repository === null
      ? null
      : {
          branch: app.repository.defaultBranch,
          url: `${context.manifest.github.webBaseUrl}/${app.repository.fullName}`,
          pending:
            app.repository.authoritativeCommit !== null &&
            servingCommit !== null &&
            app.repository.authoritativeCommit !== servingCommit
              ? {
                  commit: app.repository.authoritativeCommit,
                  dispatched:
                    newestBuild !== undefined &&
                    newestBuild.status !== 'FAILED' &&
                    commitOf(newestBuild.commit) ===
                      app.repository.authoritativeCommit,
                }
              : null,
        };

  const releaseBuild = latestDeploy?.build ?? newestBuild;
  const workspace: WorkspaceView = {
    app: app.name,
    appId: app.id,
    componentId: selected?.id,
    targetId: workspaceTarget?.id,
    vesselId: workspaceTarget?.vessel.id,
    latestDeployId: latestDeploy?.id,
    latestBuildId: selected?.builds[0]?.id,
    releaseBuildId: releaseBuild?.id,
    releaseEvidence: releaseBuild
      ? {
          ...buildEvidence(releaseBuild),
          runner: releaseBuild.runner,
          runnerAdapter:
            context.manifest.build.routes.find(
              (route) => route.name === releaseBuild.runner,
            )?.adapter ?? null,
          artifactDigest: releaseBuild.artifactDigest,
          commit: releaseBuild.commit,
        }
      : undefined,
    target: workspaceTarget?.adapter ?? 'none',
    vessel: workspaceTarget?.vessel.name ?? 'none',
    prerequisitesMet: workspaceTarget
      ? workspaceTarget.health === 'healthy'
      : false,
    phase: phaseFor(latestDeploy?.phase, selected?.builds[0]?.status),
    url,
    urlLive:
      url !== '' &&
      latestDeploy?.phase === 'LIVE' &&
      latestDeploy.faultyAt === null,
    faulty: latestDeploy?.faultyAt != null,
    release: latestDeploy
      ? `Deploy ${latestDeploy.id}`
      : selected?.builds[0]
        ? `Build ${selected.builds[0].id}`
        : 'none',
    components,
    configKeys,
    datastores: Array.from(datastoresMap.values()),
    activity,
    runtime,
    autoDeploy: app.sourceKind === 'repo' ? app.autoDeploy : null,
    domain,
    archiveSourced: app.sourceKind !== 'repo',
    buildRoute,
    buildRouteOptions,
    ...(latestDeploy === undefined
      ? {}
      : {
          commit: latestDeploy.build.commit,
          commitMessage: latestDeploy.build.commitMessage,
          when: elapsedSince(latestDeploy.createdAt, now),
          at: latestDeploy.createdAt.toISOString(),
        }),
    ...(diagnosis === null ? {} : { diagnosis }),
    ...(drift === null ? {} : { drift }),
    ...(unmetPrerequisites.length === 0 ? {} : { unmetPrerequisites }),
    ...(lock === null ? {} : { lock }),
    ...(source === null ? {} : { source }),
  };

  return ok({ workspace });
};

function domainOf(
  app: string,
  comps: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: ComponentKind;
    readonly expose: boolean | null;
    readonly reach: Reach;
    readonly zone: string | null;
    readonly vanityLabel: string | null;
  }[],
  placements: readonly Placement[],
  zones: DnsZones,
): AppDomainView {
  return {
    zones: zones.map((zone) => ({ name: zone.name, reaches: zone.reaches })),
    components: comps.map((comp) => {
      const serves = servesNetwork(comp);
      const label = serves ? comp.vanityLabel : null;
      const zone = zoneFor(comp.reach, zones, comp.zone);
      const placed = placements.filter(
        (placement) => placement.componentId === comp.id,
      );
      const coreNamesIt =
        placed.length === 0 ||
        placed.some((placement) => coreMintsCanonical(placement.adapter));
      return {
        componentId: comp.id,
        component: comp.name,
        reach: comp.reach,
        serves,
        label: comp.vanityLabel,
        zone: comp.zone,
        servingZones: zonesServing(comp.reach, zones),
        zoneFits:
          comp.zone === null || zoneServes(comp.zone, comp.reach, zones),
        canonical:
          zone === null || !coreNamesIt
            ? null
            : componentCanonical({ app, component: comp.name, zone }),
        vanity: zone === null || label === null ? null : vanity(label, zone),
        hostnames: placed.flatMap((placement) =>
          namesUnder(app, placement, zones, comp.zone, label),
        ),
      };
    }),
  };
}

function evidenceOf(debug: unknown): string | null {
  if (debug === null || debug === undefined) return null;
  if (typeof debug === 'string') return debug.trim() === '' ? null : debug;
  const serialised = JSON.stringify(debug);
  if (serialised === undefined || serialised === '{}' || serialised === '[]') {
    return null;
  }
  return serialised;
}

const RETAINED_RUNS = 10;

interface PlacedJob {
  readonly ref: string | null;
  readonly target: {
    readonly id: string;
    readonly adapter: TargetAdapter;
    readonly connection: TargetConnection | null;
    readonly vessel: {
      readonly name: string;
      readonly location: VesselLocation | null;
      readonly servedHosts: readonly string[] | null;
      readonly reachableRegistries: readonly string[] | null;
    } | null;
  } | null;
}

async function executionsOf(
  context: CommandContext,
  componentId: string,
  placed: PlacedJob | null,
  now: Date,
): Promise<Runtime> {
  const surface = placed?.target ?? null;
  const vessel = surface?.vessel ?? null;
  if (placed?.ref == null || surface === null || vessel === null) {
    return {
      kind: 'none',
      because: 'This job has not been placed on a Target yet.',
    };
  }
  if (!hasTargetConnection(surface) || !hasVesselLocation(vessel)) {
    return {
      kind: 'none',
      because: `${targetLabel({ vessel: vessel.name, adapter: surface.adapter })} is not connected, so its runs cannot be read.`,
    };
  }
  const adapter = context.adapters.deploy(surface.adapter);
  if (adapter === null) {
    return {
      kind: 'none',
      because: `This installation has no ${surface.adapter} adapter.`,
    };
  }

  const runnable = {
    kind: 'executions',
    componentId,
    targetId: surface.id,
    retained: RETAINED_RUNS,
  } as const;

  let runs: JobRuns;
  try {
    runs = await adapter.executions(
      deployTargetOf(surface, vessel),
      placed.ref,
      RETAINED_RUNS,
    );
  } catch (cause) {
    return {
      ...runnable,
      executions: [],
      because: `The runs on ${targetLabel({ vessel: vessel.name, adapter: surface.adapter })} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
  if (runs.kind === 'none') return { kind: 'none', because: runs.because };

  return {
    ...runnable,
    executions: runs.executions.map((execution) => ({
      name: execution.name,
      outcome: execution.outcome,
      detail: execution.detail ?? '',
      when:
        execution.startedAt === null
          ? 'just now'
          : elapsedSince(execution.startedAt, now),
    })),
  };
}

function isSuperseded(
  release: {
    readonly id: number;
    readonly componentId: string;
    readonly targetId: string;
    readonly phase: string;
  },
  desiredDeployByPair: ReadonlyMap<string, number | null>,
): boolean {
  if (release.phase !== 'LIVE') return false;
  const desired =
    desiredDeployByPair.get(`${release.componentId}@${release.targetId}`) ??
    null;
  return desired !== null && desired !== release.id;
}

function checkpointTitle(
  kind: 'build' | 'deploy',
  phase: string | null,
  deployId: number | null,
  buildId: number | null,
  superseded = false,
): string {
  const id = kind === 'deploy' ? deployId : buildId;
  const noun = kind === 'deploy' ? 'Deploy' : 'Build';
  const subject = id === null ? noun : `${noun} ${id}`;
  if (superseded) return `${subject} superseded`;
  return phase ? `${subject} ${phase.toLowerCase()}` : subject;
}

function phaseFor(
  deploy: DeployPhase | undefined,
  build: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | undefined,
): DeployPhase {
  if (deploy !== undefined) return deploy;
  switch (build) {
    case 'RUNNING':
      return 'APPLYING';
    case 'SUCCEEDED':
      return 'WAITING';
    case 'FAILED':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

function reachOf(seconds: number): string {
  if (seconds <= 0) return 'live only';
  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return `${days} day${days === 1 ? '' : 's'}`;
  }
  if (seconds % 3_600 === 0) {
    const hours = seconds / 3_600;
    return `${hours} hour${hours === 1 ? '' : 's'}`;
  }
  return `${seconds} seconds`;
}
