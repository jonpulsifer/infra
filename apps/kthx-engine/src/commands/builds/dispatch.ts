import { and, eq, gte, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import type {
  BuildAdapter,
  BuildSource,
  BuildSpec,
} from '../../adapters/build/contract.ts';
import type { FailureReason } from '../../adapters/deploy/contract.ts';
import {
  apps,
  builds,
  components,
  componentTargetDesired,
  repositories,
  targets,
  vessels,
} from '../../db/schema.ts';
import {
  artifactTags,
  componentRepositories,
  publishableRegistries,
  registryFlavour,
  registryHostOf,
} from '../../domain/artifact-name.ts';
import {
  type BuildAttemptRef,
  recordBuildEvent,
} from '../../domain/attempt-log.ts';
import {
  buildRouteCandidates,
  DEFAULT_MINIMUM_BUILD_LEVEL,
} from '../../domain/build-route.ts';
import { vercelFrameworkOf } from '../../domain/detection/declared.ts';
import {
  type Declaration,
  parseKthxFile,
  readDeclaration,
} from '../../domain/detection/kthx-file.ts';
import { DEFAULT_PLATFORM } from '../../domain/placement.ts';
import { repositoryRefOf } from '../../domain/repository.ts';
import { buildOriginOf, type Source } from '../../domain/source.ts';
import { targetLabel } from '../../domain/target.ts';
import { isFetchableBundleLocation } from '../../storage/archives.ts';
import { parseGcsLocation, signedObjectUrl } from '../../storage/signed-url.ts';
import { reconcilerDispatchAttempts } from '../../telemetry/index.ts';
import { isBuildTimeConfig, readBuildArgs } from '../config/build-args.ts';
import {
  declaredBuildSecrets,
  resolveBuildSecrets,
} from '../config/build-secrets.ts';
import {
  type CommandContext,
  type CommandFailureCode,
  type CommandResult,
  failed,
  ok,
} from '../types.ts';

export const CONCURRENT_BUILDS_PER_APP = 3;

export const DISPATCH_LEASE_TIMEOUT_MS = 10 * 60 * 1000;

export const DISPATCH_LEASE_REFRESH_MS = DISPATCH_LEASE_TIMEOUT_MS / 4;

export const DISPATCH_BACKOFF_BASE_MS = 1_000;
export const DISPATCH_BACKOFF_CAP_MS = 5 * 60 * 1000;

export function dispatchBackoffMs(attempts: number): number {
  return Math.min(
    DISPATCH_BACKOFF_CAP_MS,
    DISPATCH_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1),
  );
}

export const dispatchBuildInput = z
  .object({
    buildId: z.number().int().positive(),
    route: z.string().trim().min(1),
    placementTargetId: z.uuid().optional(),
    dispatchId: z.uuid().optional(),
  })
  .strict();

export type DispatchBuildInput = z.infer<typeof dispatchBuildInput>;

export interface DispatchBuildResult {
  readonly buildId: number;
  readonly status: 'SUCCEEDED' | 'FAILED';
  readonly artifactDigest: string | null;
  readonly runner: string;
  readonly dispatchId: string;
  readonly ran: boolean;
}

export type BuildDispatchContext = Pick<
  CommandContext,
  'db' | 'adapters' | 'clock' | 'manifest'
>;

interface TargetBuildPolicy {
  readonly name: string;
  readonly minimumLevel: 1 | 2 | 3;
}

async function targetBuildPolicy(
  context: Pick<CommandContext, 'db'>,
  targetId: string | undefined,
): Promise<TargetBuildPolicy | null> {
  if (targetId === undefined) return null;
  const [target] = await context.db
    .select({
      vessel: vessels.name,
      adapter: targets.adapter,
      minBuildLevel: targets.minBuildLevel,
    })
    .from(targets)
    .innerJoin(vessels, eq(vessels.id, targets.vesselId))
    .where(eq(targets.id, targetId));
  if (target === undefined) return null;
  return {
    name: targetLabel(target),
    minimumLevel: (target.minBuildLevel ?? DEFAULT_MINIMUM_BUILD_LEVEL) as
      | 1
      | 2
      | 3,
  };
}

function routeRefusedByTarget(
  policy: TargetBuildPolicy | null,
  adapter: BuildAdapter,
): string | null {
  if (policy === null) return null;
  const [candidate] = buildRouteCandidates(
    [{ name: adapter.name, level: adapter.buildLevel }],
    { minimumLevel: policy.minimumLevel },
  );
  return candidate === undefined || candidate.eligible
    ? null
    : `${policy.name} will not take a build from ${adapter.name}: ${candidate.reason}`;
}

async function fetchableBundleLocation(
  context: Pick<BuildDispatchContext, 'manifest'>,
  app: Pick<typeof apps.$inferSelect, 'name' | 'sourceKind'>,
  location: string,
): Promise<CommandResult<string>> {
  if (parseGcsLocation(location) === null) {
    if (isFetchableBundleLocation(location)) return ok(location);
    const remedy =
      app.sourceKind === 'repo'
        ? `deploy ${app.name} again to stage a fresh bundle from its repository`
        : `upload ${app.name}'s archive again to stage it in the depot`;
    return failed(
      'NOT_BUILDABLE',
      `${app.name}'s staged bundle is at ${location}, which names this installation's own disk rather than anything a build route can fetch — ${remedy}`,
    );
  }

  const federation = context.manifest?.cloud?.federation ?? null;
  if (federation === null) {
    return failed(
      'NOT_BUILDABLE',
      `the staged bundle is in cloud storage and this installation configures no federation to reach it, so no route could fetch ${location}`,
    );
  }

  try {
    return ok(await signedObjectUrl({ location, federation }));
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return failed(
      'NOT_BUILDABLE',
      `could not mint a signed URL for the staged bundle at ${location}, so no route could fetch it: ${detail}`,
    );
  }
}

async function vercelFrameworkFor(
  context: Pick<CommandContext, 'adapters'>,
  input: {
    readonly artifactType: BuildSpec['artifactType'];
    readonly source: Source;
    readonly repository: {
      readonly installationId: string;
      readonly fullName: string;
    } | null;
  },
): Promise<string | null> {
  if (input.artifactType !== 'vercel-output') return null;
  if (input.source.kind !== 'repo') return null;
  if (input.repository === null) return null;
  const host = context.adapters.repository();
  if (host === null) return null;

  const path =
    input.source.subpath === '.'
      ? 'package.json'
      : `${input.source.subpath}/package.json`;

  let manifest: string | null;
  try {
    manifest = await host.readFile(
      repositoryRefOf(input.repository),
      input.repository.fullName,
      input.source.commit,
      path,
    );
  } catch {
    return null;
  }
  if (manifest === null) return null;
  return vercelFrameworkOf(manifest);
}

async function outputDirectoryFor(
  context: Pick<CommandContext, 'adapters'>,
  input: {
    readonly artifactType: BuildSpec['artifactType'];
    readonly source: Source;
    readonly repository: {
      readonly installationId: string;
      readonly fullName: string;
    } | null;
  },
): Promise<string | null> {
  if (input.artifactType !== 'files') return null;
  if (input.source.kind !== 'repo') return null;
  if (input.repository === null) return null;
  const host = context.adapters.repository();
  if (host === null) return null;

  const { repository, source } = input;
  let declaration: Declaration | null;
  try {
    declaration = await readDeclaration(source.subpath, (path) =>
      host.readFile(
        repositoryRefOf(repository),
        repository.fullName,
        source.commit,
        path,
      ),
    );
  } catch {
    return null;
  }
  if (declaration === null) return null;

  try {
    const proposal = parseKthxFile(declaration.document, declaration.path);
    return proposal.build.frontend === 'railpack'
      ? proposal.build.outputDirectory
      : null;
  } catch {
    return null;
  }
}

type RefusalDisposition =
  | { readonly kind: 'closes'; readonly reason: FailureReason }
  | { readonly kind: 'waits' };

export interface RefusalSubject {
  readonly attempt: BuildAttemptRef;
  readonly waitingOn: string | null;
  readonly attempts: number;
  readonly dispatchId?: string;
}

const LOST_CLAIM_SENTENCE =
  'this dispatch lost its claim to another reconciler and wrote nothing; ' +
  'the attempt that holds the claim reports what happened';

async function lostClaim<Output>(
  context: Pick<BuildDispatchContext, 'db'>,
  attempt: BuildAttemptRef,
): Promise<CommandResult<Output>> {
  await recordBuildEvent(context.db, attempt, {
    type: 'log',
    line: LOST_CLAIM_SENTENCE,
    resource: 'dispatch',
  });
  reconcilerDispatchAttempts.add(1, { outcome: 'lost' });
  return failed('NOT_BUILDABLE', LOST_CLAIM_SENTENCE);
}

async function refuseDispatch<Output>(
  context: Pick<BuildDispatchContext, 'db' | 'clock'>,
  subject: RefusalSubject,
  code: CommandFailureCode,
  sentence: string,
  disposition: RefusalDisposition,
): Promise<CommandResult<Output>> {
  if (disposition.kind === 'closes') {
    const closed = await recordDispatchClose(
      context,
      subject,
      sentence,
      disposition.reason,
    );
    if (!closed) return lostClaim(context, subject.attempt);
    return failed(code, sentence);
  }

  await recordDispatchWait(context, subject, sentence);
  return failed(code, sentence);
}

export async function recordDispatchClose(
  context: Pick<BuildDispatchContext, 'db'>,
  subject: RefusalSubject,
  sentence: string,
  reason: FailureReason,
): Promise<boolean> {
  const closed = await context.db
    .update(builds)
    .set({ status: 'FAILED', dispatchWaitingOn: null })
    .where(
      subject.dispatchId === undefined
        ? eq(builds.id, subject.attempt.buildId)
        : and(
            eq(builds.id, subject.attempt.buildId),
            eq(builds.dispatchId, subject.dispatchId),
          ),
    )
    .returning({ id: builds.id });
  if (subject.dispatchId !== undefined && closed.length === 0) return false;
  await recordBuildEvent(context.db, subject.attempt, {
    type: 'log',
    line: sentence,
    resource: 'dispatch',
  });
  await recordBuildEvent(context.db, subject.attempt, {
    type: 'status',
    phase: 'FAILED',
    reason,
  });
  reconcilerDispatchAttempts.add(1, { outcome: 'closed' });
  return true;
}

export async function recordDispatchWait(
  context: Pick<BuildDispatchContext, 'db' | 'clock'>,
  subject: RefusalSubject,
  sentence: string,
): Promise<void> {
  if (subject.waitingOn !== sentence) {
    await recordBuildEvent(context.db, subject.attempt, {
      type: 'log',
      line: sentence,
      resource: 'dispatch',
    });
  }
  const attempts = subject.attempts + 1;
  const now = context.clock?.now() ?? new Date();
  await context.db
    .update(builds)
    .set({
      dispatchWaitingOn: sentence,
      dispatchAttempts: attempts,
      nextDispatchAt: new Date(now.getTime() + dispatchBackoffMs(attempts)),
    })
    .where(eq(builds.id, subject.attempt.buildId));
  reconcilerDispatchAttempts.add(1, { outcome: 'waiting' });
}

export const dispatchBuild = async (
  input: DispatchBuildInput,
  context: BuildDispatchContext,
): Promise<CommandResult<DispatchBuildResult>> => {
  const [build] = await context.db
    .select()
    .from(builds)
    .where(eq(builds.id, input.buildId));
  if (build === undefined) {
    return failed('NOT_FOUND', `there is no Build with id ${input.buildId}`);
  }

  const [component] = await context.db
    .select()
    .from(components)
    .where(eq(components.id, build.componentId));
  if (component === undefined) {
    return failed(
      'NOT_FOUND',
      `Build ${build.id} names a Component that no longer exists`,
    );
  }

  const [app] = await context.db
    .select()
    .from(apps)
    .where(eq(apps.id, component.appId));
  if (app === undefined) {
    return failed(
      'NOT_FOUND',
      `Component ${component.id} names an App that no longer exists`,
    );
  }
  const [repository] =
    app.repositoryId === null
      ? []
      : await context.db
          .select({
            fullName: repositories.fullName,
            installationId: repositories.installationId,
          })
          .from(repositories)
          .where(eq(repositories.id, app.repositoryId))
          .limit(1);

  if (build.status === 'SUCCEEDED' && build.artifactDigest !== null) {
    return ok({
      buildId: build.id,
      status: 'SUCCEEDED' as const,
      artifactDigest: build.artifactDigest,
      runner: build.runner ?? 'supplied',
      dispatchId: build.dispatchId ?? input.dispatchId ?? 'supplied',
      ran: false,
    });
  }

  const subject: RefusalSubject = {
    attempt: {
      appId: app.id,
      componentId: component.id,
      buildId: build.id,
    },
    waitingOn: build.dispatchWaitingOn,
    attempts: build.dispatchAttempts,
  };

  if (build.bundleDigest === null) {
    return refuseDispatch(
      context,
      subject,
      'NOT_BUILDABLE',
      `Build ${build.id} has no staged bundle, so no route can be given one`,
      { kind: 'closes', reason: 'ARTIFACT_UNAVAILABLE' },
    );
  }

  const adapter = context.adapters.build(input.route);
  if (adapter === null) {
    return refuseDispatch(
      context,
      subject,
      'NOT_FOUND',
      `this installation has no build route named ${input.route}, so nothing can run this Build until one is configured`,
      { kind: 'waits' },
    );
  }

  const placements = await context.db
    .select({ targetId: componentTargetDesired.targetId })
    .from(componentTargetDesired)
    .where(eq(componentTargetDesired.componentId, component.id));

  let effectiveTargetId = input.placementTargetId;
  if (effectiveTargetId !== undefined) {
    if (
      placements.length > 0 &&
      !placements.some((p) => p.targetId === effectiveTargetId)
    ) {
      return refuseDispatch(
        context,
        subject,
        'NOT_BUILDABLE',
        `Target ${effectiveTargetId} is not a placement target for Component ${component.id}`,
        { kind: 'waits' },
      );
    }
  } else {
    if (placements.length === 1) {
      effectiveTargetId = placements[0]!.targetId;
    } else if (placements.length > 1) {
      return refuseDispatch(
        context,
        subject,
        'NOT_BUILDABLE',
        `Component ${component.id} has multiple target placements, so dispatch must name an explicit placementTargetId`,
        { kind: 'waits' },
      );
    }
  }

  const targetPolicy = await targetBuildPolicy(context, effectiveTargetId);
  const refusal = routeRefusedByTarget(targetPolicy, adapter);
  if (refusal !== null) {
    return refuseDispatch(context, subject, 'NOT_BUILDABLE', refusal, {
      kind: 'waits',
    });
  }

  if (build.bundleLocation === null) {
    return refuseDispatch(
      context,
      subject,
      'NOT_BUILDABLE',
      `Build ${build.id} has no staged bundle location, so no route can fetch it`,
      { kind: 'closes', reason: 'ARTIFACT_UNAVAILABLE' },
    );
  }

  const attempt = subject.attempt;

  const allRegistries = context.manifest.supplyChain.registry;
  const storedHosts = new Set(
    (await context.adapters.registryCredentials?.()?.list())?.map(
      (one) => one.host,
    ) ?? [],
  );
  const registries = publishableRegistries({
    registries: allRegistries,
    selfAuthorized: adapter.selfAuthorizedRegistries,
    storedHosts,
  });
  if (registries.length === 0) {
    return refuseDispatch(
      context,
      subject,
      'NOT_BUILDABLE',
      `the "${adapter.name}" route can authorize a push to none of the ` +
        `registries this installation publishes to (${allRegistries.join(', ')}), ` +
        'so a build on it would have nowhere to put the artifact. Store a ' +
        'registry credential for one of them, or build on a route whose own ' +
        'identity reaches one.',
      { kind: 'waits' },
    );
  }
  const destinations = componentRepositories({
    registries,
    app: app.name,
    component: component.name,
  });
  if (destinations === null) {
    const sentence =
      `App "${app.name}" / Component "${component.name}" cannot name a ` +
      `repository under ${registries.join(' or ')}: a registry ` +
      `path segment is lowercase alphanumerics separated by "-", "_" or "."`;
    return refuseDispatch(context, subject, 'NOT_BUILDABLE', sentence, {
      kind: 'closes',
      reason: 'REJECTED',
    });
  }

  const source: Source =
    app.sourceKind === 'repo'
      ? {
          kind: 'repo',
          url: repository?.fullName ?? app.sourceRepoUrl ?? '',
          commit: build.commit.split('#')[0] ?? build.commit,
          subpath: app.sourceRepoSubpath ?? '.',
          location: build.bundleLocation,
        }
      : {
          kind: 'archive',
          digest: build.bundleDigest,
          location: build.bundleLocation,
          contents: 'source',
          subpath: build.bundleSubpath ?? '.',
        };

  const credentials = context.adapters.registryCredentials?.() ?? null;
  const destinationHosts = [...new Set(destinations.map(registryHostOf))];
  const unauthorizedHosts = destinationHosts.filter(
    (host) => !adapter.selfAuthorizedRegistries.includes(registryFlavour(host)),
  );
  const registryAuth =
    (await credentials?.authFor(
      adapter.carriesHeldSecret ? destinationHosts : unauthorizedHosts,
    )) ?? [];

  if (registryAuth.length > 0 && !adapter.carriesHeldSecret) {
    const hosts = registryAuth.map((one) => one.host).join(', ');
    return refuseDispatch(
      context,
      subject,
      'NOT_BUILDABLE',
      `this installation holds a registry credential for ${hosts}, and the ` +
        `"${adapter.name}" route cannot carry one — its dispatch inputs are ` +
        'readable by anyone who can see the run. Admit a route that runs the ' +
        'build in a container of its own, or remove the credential if that ' +
        'registry does not need one.',
      { kind: 'waits' },
    );
  }

  const buildSecretNames =
    effectiveTargetId === undefined
      ? []
      : await declaredBuildSecrets(context, component.id, effectiveTargetId);
  if (buildSecretNames.length > 0 && !adapter.carriesHeldSecret) {
    return refuseDispatch(
      context,
      subject,
      'NOT_BUILDABLE',
      `${component.name} declares build secrets (${buildSecretNames.join(', ')}), ` +
        `and the "${adapter.name}" route cannot carry one — its dispatch ` +
        'inputs are readable by anyone who can see the run. Admit a route ' +
        'that runs the build in a container of its own, or remove the ' +
        'declarations if the build no longer needs them.',
      { kind: 'waits' },
    );
  }
  let buildSecrets: BuildSpec['buildSecrets'] = [];
  if (buildSecretNames.length > 0 && effectiveTargetId !== undefined) {
    const resolved = await resolveBuildSecrets(
      context,
      component.id,
      effectiveTargetId,
    );
    if ('refusal' in resolved) {
      return refuseDispatch(
        context,
        subject,
        'NOT_BUILDABLE',
        resolved.refusal,
        {
          kind: 'waits',
        },
      );
    }
    buildSecrets = resolved.secrets;
  }

  const spec: BuildSpec = {
    artifactType: build.artifactType,
    kind: component.kind,
    platform: DEFAULT_PLATFORM,
    destinations,
    registryAuth,
    buildSecrets,
    tags: artifactTags(build.bundleDigest),
    buildArgs:
      effectiveTargetId === undefined || !isBuildTimeConfig(component.kind)
        ? {}
        : await readBuildArgs(context.db, component.id, effectiveTargetId),
    outputDirectory: await outputDirectoryFor(context, {
      artifactType: build.artifactType,
      source,
      repository: repository ?? null,
    }),
    vercelFramework: await vercelFrameworkFor(context, {
      artifactType: build.artifactType,
      source,
      repository: repository ?? null,
    }),
  };

  if (spec.artifactType === 'vercel-output' && spec.vercelFramework === null) {
    return refuseDispatch(
      context,
      subject,
      'NOT_BUILDABLE',
      `${component.name} is placed on a Vercel Target, which builds through the platform's own framework builder — and nothing in this scope's package.json names a framework kthx recognises. Vercel performs no detection of its own: a build with no framework is built as a plain directory of files and would serve this project's sources with no functions at all, so it is refused instead.`,
      { kind: 'waits' },
    );
  }

  const dispatchId = input.dispatchId ?? crypto.randomUUID();
  const now = context.clock?.now() ?? new Date();
  const leaseCutoff = new Date(now.getTime() - DISPATCH_LEASE_TIMEOUT_MS);

  const claimResult = await context.db.transaction(async (tx) => {
    await tx
      .select({ id: apps.id })
      .from(apps)
      .where(eq(apps.id, app.id))
      .for('update');

    const running = await tx
      .select({ id: builds.id })
      .from(builds)
      .innerJoin(components, eq(builds.componentId, components.id))
      .where(
        and(
          eq(components.appId, app.id),
          eq(builds.status, 'RUNNING'),
          or(isNull(builds.leasedAt), gte(builds.leasedAt, leaseCutoff)),
        ),
      );

    if (running.length >= CONCURRENT_BUILDS_PER_APP) {
      return { type: 'CONCURRENCY_EXCEEDED' as const, count: running.length };
    }

    const [claimedRow] = await tx
      .update(builds)
      .set({
        status: 'RUNNING',
        runner: adapter.name,
        logFidelity: adapter.logFidelity,
        dispatchId,
        leasedAt: now,
        runUrl: null,
        buildSecretNames,
        dispatchWaitingOn: null,
        dispatchAttempts: 0,
        nextDispatchAt: null,
      })
      .where(
        and(
          eq(builds.id, build.id),
          or(
            eq(builds.status, 'PENDING'),
            eq(builds.dispatchId, dispatchId),
            and(
              eq(builds.status, 'RUNNING'),
              isNotNull(builds.leasedAt),
              lt(builds.leasedAt, leaseCutoff),
            ),
          ),
        ),
      )
      .returning({ id: builds.id, dispatchId: builds.dispatchId });

    if (claimedRow !== undefined) {
      return {
        type: 'CLAIMED' as const,
        dispatchId: claimedRow.dispatchId ?? dispatchId,
      };
    }

    return { type: 'NOT_CLAIMED' as const };
  });

  if (claimResult.type === 'CONCURRENCY_EXCEEDED') {
    return refuseDispatch(
      context,
      subject,
      'NOT_BUILDABLE',
      `${app.name} already has ${claimResult.count} builds running, which is this installation's limit`,
      { kind: 'waits' },
    );
  }

  if (claimResult.type === 'NOT_CLAIMED') {
    const [current] = await context.db
      .select({
        status: builds.status,
        artifactDigest: builds.artifactDigest,
        runner: builds.runner,
        dispatchId: builds.dispatchId,
      })
      .from(builds)
      .where(eq(builds.id, build.id));
    if (current?.status === 'SUCCEEDED') {
      return ok({
        buildId: build.id,
        status: 'SUCCEEDED',
        artifactDigest: current.artifactDigest,
        runner: current.runner ?? 'supplied',
        dispatchId: current.dispatchId ?? dispatchId,
        ran: false,
      });
    }
    if (current?.status === 'FAILED') {
      return ok({
        buildId: build.id,
        status: 'FAILED',
        artifactDigest: null,
        runner: current.runner ?? adapter.name,
        dispatchId: current.dispatchId ?? dispatchId,
        ran: false,
      });
    }
    reconcilerDispatchAttempts.add(1, { outcome: 'lost' });
    return failed(
      'NOT_BUILDABLE',
      `Build ${build.id} is already running on ${current?.runner ?? adapter.name}`,
    );
  }

  const activeDispatchId = claimResult.dispatchId;

  const mine = and(
    eq(builds.id, build.id),
    eq(builds.dispatchId, activeDispatchId),
  );

  const fetchable = await fetchableBundleLocation(
    context,
    app,
    build.bundleLocation,
  );
  if (!fetchable.ok) {
    if (!isFetchableBundleLocation(build.bundleLocation)) {
      return refuseDispatch(
        context,
        { ...subject, dispatchId: activeDispatchId },
        'NOT_BUILDABLE',
        fetchable.failure.message,
        { kind: 'closes', reason: 'ARTIFACT_UNAVAILABLE' },
      );
    }
    const sentence = fetchable.failure.message;
    if (subject.waitingOn !== sentence) {
      await recordBuildEvent(context.db, subject.attempt, {
        type: 'log',
        line: sentence,
        resource: 'dispatch',
      });
    }
    const attempts = subject.attempts + 1;
    await context.db
      .update(builds)
      .set({
        status: 'PENDING',
        runner: null,
        logFidelity: null,
        dispatchId: null,
        leasedAt: null,
        dispatchWaitingOn: sentence,
        dispatchAttempts: attempts,
        nextDispatchAt: new Date(now.getTime() + dispatchBackoffMs(attempts)),
      })
      .where(and(mine, eq(builds.status, 'RUNNING')));
    reconcilerDispatchAttempts.add(1, { outcome: 'waiting' });
    return failed('NOT_BUILDABLE', sentence);
  }

  const buildSource: BuildSource = {
    bundleDigest: build.bundleDigest,
    origin: buildOriginOf({ ...source, location: fetchable.value }),
  };
  reconcilerDispatchAttempts.add(1, { outcome: 'dispatched' });

  const renewal = setInterval(() => {
    void context.db
      .update(builds)
      .set({ leasedAt: context.clock?.now() ?? new Date() })
      .where(and(mine, eq(builds.status, 'RUNNING')))
      .catch(() => {});
  }, DISPATCH_LEASE_REFRESH_MS);

  try {
    const stream = adapter.build(buildSource, spec, activeDispatchId);
    let next = await stream.next();
    while (!next.done) {
      const event = next.value;
      if (event.type === 'runner') {
        await context.db.update(builds).set({ runUrl: event.url }).where(mine);
        next = await stream.next();
        continue;
      }
      await recordBuildEvent(
        context.db,
        attempt,
        event.type === 'log'
          ? {
              type: 'log',
              line: event.line,
              ...(event.step ? { resource: event.step } : {}),
            }
          : { type: 'status', phase: event.state, resource: event.step },
      );
      next = await stream.next();
    }
    const result = next.value;

    if (result.status === 'FAILED') {
      const settled = await context.db
        .update(builds)
        .set({ status: 'FAILED' })
        .where(mine)
        .returning({ id: builds.id });
      if (settled.length === 0) return lostClaim(context, attempt);
      await recordBuildEvent(context.db, attempt, {
        type: 'status',
        phase: 'FAILED',
        reason: result.reason,
      });
      return ok({
        buildId: build.id,
        status: 'FAILED' as const,
        artifactDigest: null,
        runner: adapter.name,
        dispatchId: activeDispatchId,
        ran: true,
      });
    }

    const finalized = await context.adapters.supplyChain().finalize({
      artifact: result.artifact,
      provenance: result.provenance,
      backend: adapter.name,
      expectedBuilderId: adapter.provenanceBuilderId,
      maximumLevel: adapter.buildLevel,
      minimumLevel: targetPolicy?.minimumLevel ?? 1,
      source: buildSource,
    });
    if (!finalized.ok) {
      const settled = await context.db
        .update(builds)
        .set({ status: 'FAILED' })
        .where(mine)
        .returning({ id: builds.id });
      if (settled.length === 0) return lostClaim(context, attempt);
      await recordBuildEvent(context.db, attempt, {
        type: 'log',
        line: `supply-chain admission failed: ${finalized.message}`,
        resource: 'provenance',
      });
      await recordBuildEvent(context.db, attempt, {
        type: 'status',
        phase: 'FAILED',
        reason: 'BUILD_FAILED',
      });
      return ok({
        buildId: build.id,
        status: 'FAILED' as const,
        artifactDigest: null,
        runner: adapter.name,
        dispatchId: activeDispatchId,
        ran: true,
      });
    }

    const settled = await context.db
      .update(builds)
      .set({
        status: 'SUCCEEDED',
        artifactDigest: result.artifact.digest,
        artifactRefs: [...result.artifact.refs],
        baseDigest: result.baseDigest,
        provenance: finalized.assessment,
        verifiedBuildLevel: finalized.assessment.achievedLevel,
        signature: finalized.signature,
        buildkitProvenanceRef: result.buildkitProvenanceRef,
        sbomRef: result.sbomRef,
      })
      .where(mine)
      .returning({ id: builds.id });
    if (settled.length === 0) return lostClaim(context, attempt);

    await recordBuildEvent(context.db, attempt, {
      type: 'status',
      phase: 'SUCCEEDED',
    });

    return ok({
      buildId: build.id,
      status: 'SUCCEEDED' as const,
      artifactDigest: result.artifact.digest,
      runner: adapter.name,
      dispatchId: activeDispatchId,
      ran: true,
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    const settled = await context.db
      .update(builds)
      .set({ status: 'FAILED' })
      .where(mine)
      .returning({ id: builds.id });
    if (settled.length === 0) return lostClaim(context, attempt);
    await recordBuildEvent(context.db, attempt, {
      type: 'log',
      line: `build dispatch failed: ${detail}`,
    });
    await recordBuildEvent(context.db, attempt, {
      type: 'status',
      phase: 'FAILED',
      reason: 'INTERNAL',
    });
    return ok({
      buildId: build.id,
      status: 'FAILED' as const,
      artifactDigest: null,
      runner: adapter.name,
      dispatchId: activeDispatchId,
      ran: true,
    });
  } finally {
    clearInterval(renewal);
  }
};
