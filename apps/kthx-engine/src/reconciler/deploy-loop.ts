import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  lte,
  notExists,
  or,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  blameFor,
  type DeployAdapter,
  type DeployEvent,
  type DeployPhase,
  type DeployVerdict,
  type ObservedState,
} from '../adapters/deploy/contract.ts';
import { kthxRefusal } from '../commands/apps/kthx-names.ts';
import { holderLabel, nameClash } from '../commands/apps/names.ts';
import type { AdapterRegistry, Clock } from '../commands/types.ts';
import type { InstallationManifest } from '../config/manifest.schema.ts';
import type { Database } from '../db/client.ts';
import {
  apps,
  builds,
  components,
  componentTargetDesired,
  type Deploy,
  deploys,
  targets,
  vessels,
} from '../db/schema.ts';
import { recordDeployEvent } from '../domain/attempt-log.ts';
import type { DesiredState } from '../domain/desired-state.ts';
import {
  diagnosisOf,
  failureColumns,
  hasDrifted,
  scheduleDrift,
} from '../domain/diagnosis.ts';
import {
  coreMintsCanonical,
  displayUrl,
  hostnameFor,
  installationHostnames,
  isApexName,
  ownHostnameMintedIn,
  servesNetwork,
} from '../domain/naming.ts';
import {
  deployTargetOf,
  hasTargetConnection,
  hasVesselLocation,
  type TargetWithConnection,
  type VesselRef,
} from '../domain/target.ts';
import { dnsHandleFor } from '../domain/workload-name.ts';
import {
  reconcilerAttemptDuration,
  reconcilerDriftedDeploys,
  reconcilerLoopDuration,
  reconcilerPickupLatency,
  reconcilerQueueDepth,
} from '../telemetry/index.ts';

export interface DeployLoopContext {
  readonly db: Database;
  readonly adapters: Pick<AdapterRegistry, 'deploy' | 'dns' | 'kthx'>;
  readonly clock: Clock;
  readonly manifest: InstallationManifest;
}

const UNSETTLED: readonly DeployPhase[] = ['PENDING', 'APPLYING', 'WAITING'];
const IN_FLIGHT: readonly DeployPhase[] = ['APPLYING', 'WAITING'];

export const DEFAULT_CLAIM_TIMEOUT_MS = 15 * 60_000;

export const DEPLOY_HEARTBEAT_MS = 60_000;

export const DEPLOY_ATTEMPT_MAX_MS = 30 * 60_000;

export interface LoopIntervals {
  readonly fastMs: number;
  readonly slowMs: number;
}

export const DEFAULT_INTERVALS: LoopIntervals = {
  fastMs: 1_000,
  slowMs: 2_000,
};

export const DEFAULT_DRIFT_INTERVAL_MS = 5 * 60_000;

export const DEPLOY_SOAK_MS = 2 * 60_000;

export function intervalFor(
  phases: readonly DeployPhase[],
  intervals: LoopIntervals = DEFAULT_INTERVALS,
): number {
  return phases.some((phase) => UNSETTLED.includes(phase))
    ? intervals.fastMs
    : intervals.slowMs;
}

export async function unsettledPhases(
  context: DeployLoopContext,
): Promise<readonly DeployPhase[]> {
  const rows = await context.db
    .select({ phase: deploys.phase })
    .from(deploys)
    .where(inArray(deploys.phase, [...UNSETTLED]));
  return rows.map((row) => row.phase);
}

export async function claimNextDeploy(
  context: DeployLoopContext,
): Promise<Deploy | null> {
  const now = context.clock.now();
  const staleBefore = new Date(now.getTime() - DEFAULT_CLAIM_TIMEOUT_MS);
  return context.db.transaction(async (tx) => {
    const activeDeploys = alias(deploys, 'active_deploys');
    const [row] = await tx
      .select({ deploy: deploys })
      .from(deploys)
      .innerJoin(
        componentTargetDesired,
        and(
          eq(componentTargetDesired.componentId, deploys.componentId),
          eq(componentTargetDesired.targetId, deploys.targetId),
        ),
      )
      .where(
        and(
          or(
            eq(deploys.phase, 'PENDING'),
            and(
              inArray(deploys.phase, [...IN_FLIGHT]),
              lte(deploys.updatedAt, staleBefore),
            ),
          ),
          notExists(
            tx
              .select({ id: activeDeploys.id })
              .from(activeDeploys)
              .where(
                and(
                  eq(activeDeploys.componentId, deploys.componentId),
                  eq(activeDeploys.targetId, deploys.targetId),
                  inArray(activeDeploys.phase, [...IN_FLIGHT]),
                  gt(activeDeploys.updatedAt, staleBefore),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(deploys.id))
      .limit(1)
      .for('update', { of: componentTargetDesired, skipLocked: true });

    if (row === undefined) return null;

    if (row.deploy.phase === 'PENDING') {
      reconcilerPickupLatency.record(
        (now.getTime() - row.deploy.createdAt.getTime()) / 1000,
        { kind: 'deploy' },
      );
    }

    const attemptId = crypto.randomUUID();
    await tx
      .update(deploys)
      .set({ phase: 'APPLYING', updatedAt: now, attemptId })
      .where(eq(deploys.id, row.deploy.id));

    return {
      ...row.deploy,
      phase: 'APPLYING' as const,
      updatedAt: now,
      attemptId,
    };
  });
}

interface AttemptSubject {
  readonly deploy: Deploy;
  readonly app: typeof apps.$inferSelect;
  readonly component: typeof components.$inferSelect;
  readonly build: typeof builds.$inferSelect;
  readonly target: TargetWithConnection<typeof targets.$inferSelect>;
  readonly vessel: typeof vessels.$inferSelect & VesselRef;
  readonly adapter: DeployAdapter;
}

export function desiredStateFor(
  subject: AttemptSubject,
  manifest: InstallationManifest,
): DesiredState {
  const { deploy, app, component, build, target } = subject;
  return {
    deploy: String(deploy.id),
    ...deploy.desired,
    artifact: {
      type: build.artifactType,
      digest: build.artifactDigest ?? '',
      refs: build.artifactRefs ?? [],
    },
    hostname: hostnameFor({
      app: app.name,
      component: deploy.desired.component,
      adapter: target.adapter,
      reach: deploy.desired.reach,
      zones: manifest.dns.zones,
      zone: component.zone,
      vanityLabel: servesNetwork(component) ? component.vanityLabel : null,
    }),
  };
}

export interface AttemptOutcome {
  readonly deployId: number;
  readonly phase: 'LIVE' | 'FAILED' | 'LOST';
  readonly url: string | null;
}

export async function runAttempt(
  context: DeployLoopContext,
  deploy: Deploy,
): Promise<AttemptOutcome | null> {
  const subject = await subjectOf(context, deploy);
  if (subject === null) return null;

  const attempt = {
    appId: subject.app.id,
    componentId: subject.component.id,
    deployId: deploy.id,
  };
  const attemptId = deploy.attemptId;
  const desired = desiredStateFor(subject, context.manifest);
  const targetRef = deployTargetOf(subject.target, subject.vessel);

  const shadowed = ownHostnameMintedIn(
    desired.hostname,
    installationHostnames(context.manifest.controlPlane),
  );
  if (shadowed !== null) {
    return settle(context, subject, desired, {
      phase: 'FAILED',
      reason: 'REJECTED',
      detail: `${shadowed} is reserved by this installation, so no App is served on it — rename the Component or change its vanity name`,
    });
  }

  const clash = await nameClash(
    context.db,
    context.manifest.dns.zones,
    subject.component.id,
    [desired.hostname.canonical, desired.hostname.vanity ?? ''].filter(
      (name) => name !== '',
    ),
    { before: true },
  );
  if (clash !== null) {
    return settle(context, subject, desired, {
      phase: 'FAILED',
      reason: 'REJECTED',
      detail: `${clash.name} is held by ${holderLabel(clash.holder)} — change this Component's vanity name or zone, or rename it`,
    });
  }

  const kthx = context.adapters.kthx?.() ?? null;
  const held =
    kthx === null
      ? null
      : await kthxRefusal(kthx, subject.app.id, desired.hostname);
  if (held !== null) {
    return settle(context, subject, desired, {
      phase: 'FAILED',
      reason: 'REJECTED',
      detail: held,
    });
  }

  let lost = false;
  let cancelledBy: string | null = null;
  const refreshUntil = context.clock.now().getTime() + DEPLOY_ATTEMPT_MAX_MS;
  const heartbeat = setInterval(() => {
    const refreshLease = context.clock.now().getTime() < refreshUntil;
    void heartbeatAttempt(context, deploy.id, attemptId, refreshLease).then(
      (held) => {
        if (!held) lost = true;
      },
      () => {},
    );
  }, DEPLOY_HEARTBEAT_MS);

  let verdict: DeployVerdict;
  try {
    const stream = subject.adapter.apply(targetRef, desired);
    let next = await stream.next();
    while (!next.done) {
      if (lost) {
        await stream.return({
          phase: 'FAILED',
          reason: 'INTERNAL',
          detail: RECLAIMED_SENTENCE,
        });
        return abandon(context, attempt);
      }
      cancelledBy ??= await cancelRequestOn(context, deploy.id, attemptId);
      if (cancelledBy !== null) {
        await stream.return({
          phase: 'FAILED',
          reason: 'INTERNAL',
          detail: cancelledSentence(cancelledBy),
        });
        return settleCancelled(context, subject, cancelledBy);
      }
      await absorb(context, attempt, deploy.id, attemptId, next.value);
      next = await stream.next();
    }
    verdict = next.value;
  } catch (cause) {
    verdict = {
      phase: 'FAILED',
      reason: 'INTERNAL',
      detail: cause instanceof Error ? cause.message : String(cause),
    };
  } finally {
    clearInterval(heartbeat);
  }

  return settle(context, subject, desired, verdict);
}

const RECLAIMED_SENTENCE =
  'this attempt lost its claim to another reconciler and wrote nothing; ' +
  'the attempt that holds the claim reports what happened';

async function abandon(
  context: DeployLoopContext,
  attempt: { appId: string; componentId: string; deployId: number },
): Promise<AttemptOutcome> {
  await recordDeployEvent(context.db, attempt, {
    type: 'log',
    line: RECLAIMED_SENTENCE,
  });
  return { deployId: attempt.deployId, phase: 'LOST', url: null };
}

function cancelledSentence(by: string): string {
  return `cancelled by ${by}`;
}

async function cancelRequestOn(
  context: DeployLoopContext,
  deployId: number,
  attemptId: string | null,
): Promise<string | null> {
  const [row] = await context.db
    .select({ by: deploys.cancelRequestedBy })
    .from(deploys)
    .where(
      and(fencedOn(deployId, attemptId), isNotNull(deploys.cancelRequestedAt)),
    );
  return row?.by ?? null;
}

async function settleCancelled(
  context: DeployLoopContext,
  subject: AttemptSubject,
  by: string,
): Promise<AttemptOutcome> {
  const deployId = subject.deploy.id;
  const attempt = {
    appId: subject.app.id,
    componentId: subject.component.id,
    deployId,
  };
  const settled = await context.db
    .update(deploys)
    .set({
      phase: 'FAILED',
      reason: null,
      blame: null,
      detail: cancelledSentence(by),
      debug: null,
      updatedAt: context.clock.now(),
    })
    .where(fencedOn(deployId, subject.deploy.attemptId))
    .returning({ id: deploys.id });
  if (settled.length === 0) return abandon(context, attempt);

  await recordDeployEvent(context.db, attempt, {
    type: 'log',
    line: cancelledSentence(by),
  });
  await recordDeployEvent(context.db, attempt, {
    type: 'status',
    phase: 'FAILED',
  });
  return { deployId, phase: 'FAILED', url: null };
}

export async function heartbeatAttempt(
  context: DeployLoopContext,
  deployId: number,
  attemptId: string | null,
  refreshLease = true,
): Promise<boolean> {
  if (attemptId === null) return false;
  const mine = fencedOn(deployId, attemptId);
  const held = refreshLease
    ? await context.db
        .update(deploys)
        .set({ updatedAt: context.clock.now() })
        .where(mine)
        .returning({ id: deploys.id })
    : await context.db.select({ id: deploys.id }).from(deploys).where(mine);
  return held.length > 0;
}

async function absorb(
  context: DeployLoopContext,
  attempt: { appId: string; componentId: string; deployId: number },
  deployId: number,
  attemptId: string | null,
  event: DeployEvent,
): Promise<void> {
  if (event.type === 'log') {
    await recordDeployEvent(context.db, attempt, {
      type: 'log',
      line: event.line,
      ...(event.resource === undefined ? {} : { resource: event.resource }),
    });
    return;
  }

  await recordDeployEvent(context.db, attempt, {
    type: 'status',
    phase: event.phase,
    ...(event.resource === undefined ? {} : { resource: event.resource }),
    ...(event.reason === undefined ? {} : { reason: event.reason }),
  });

  if (event.phase === 'APPLYING' || event.phase === 'WAITING') {
    await context.db
      .update(deploys)
      .set({ phase: event.phase, updatedAt: context.clock.now() })
      .where(fencedOn(deployId, attemptId));
  }
}

function fencedOn(deployId: number, attemptId: string | null) {
  return and(eq(deploys.id, deployId), eq(deploys.attemptId, attemptId ?? ''));
}

async function settle(
  context: DeployLoopContext,
  subject: AttemptSubject,
  desired: DesiredState,
  verdict: DeployVerdict,
): Promise<AttemptOutcome> {
  const now = context.clock.now();
  const deployId = subject.deploy.id;
  const mine = fencedOn(deployId, subject.deploy.attemptId);
  const attempt = {
    appId: subject.app.id,
    componentId: subject.component.id,
    deployId,
  };

  if (verdict.phase === 'LIVE') {
    const canonicalUrl =
      verdict.url ?? displayUrl({ canonical: desired.hostname.canonical });

    const publishesVanity =
      coreMintsCanonical(subject.target.adapter) ||
      verdict.address !== undefined;
    const url =
      (publishesVanity ? displayUrl(desired.hostname) : null) ?? canonicalUrl;

    const settled = await context.db
      .update(deploys)
      .set({
        phase: 'LIVE',
        ref: verdict.ref,
        url,
        reason: null,
        blame: null,
        detail: null,
        debug: null,
        driftedAt: null,
        observedDigest: desired.artifact.digest,
        updatedAt: now,
      })
      .where(mine)
      .returning({ id: deploys.id });
    if (settled.length === 0) return abandon(context, attempt);

    await recordDeployEvent(context.db, attempt, {
      type: 'status',
      phase: 'LIVE',
    });

    if (!coreMintsCanonical(subject.target.adapter)) {
      await publishVanityRecord(context, attempt, desired, verdict);
    }

    return { deployId, phase: 'LIVE', url };
  }

  const diagnosis = diagnosisOf(verdict);
  const settled = await context.db
    .update(deploys)
    .set({
      ...failureColumns(diagnosis!),
      ...(verdict.ref === undefined ? {} : { ref: verdict.ref }),
      updatedAt: now,
    })
    .where(mine)
    .returning({ id: deploys.id });
  if (settled.length === 0) return abandon(context, attempt);

  await recordDeployEvent(context.db, attempt, {
    type: 'status',
    phase: 'FAILED',
    reason: verdict.reason,
  });

  return { deployId, phase: 'FAILED', url: null };
}

async function publishVanityRecord(
  context: DeployLoopContext,
  attempt: { appId: string; componentId: string; deployId: number },
  desired: DesiredState,
  verdict: Extract<DeployVerdict, { phase: 'LIVE' }>,
): Promise<void> {
  const dns = context.adapters.dns?.() ?? null;
  if (dns === null) {
    await recordDeployEvent(context.db, attempt, {
      type: 'log',
      line:
        'this installation has no DNS publisher configured, so no vanity ' +
        'record was published',
    });
    return;
  }

  const handle = dnsHandleFor(desired.app, desired.component);

  if (desired.hostname.vanity === undefined) {
    try {
      await dns.withdraw(handle);
      await recordDeployEvent(context.db, attempt, {
        type: 'log',
        line:
          `stopped stating a DNS record for ${handle}. If this App answered ` +
          'on a bare domain, that record is not withdrawn by this — remove it ' +
          'in your DNS provider.',
      });
    } catch (cause) {
      await recordDeployEvent(context.db, attempt, {
        type: 'log',
        line: `withdrawing the DNS record for ${handle} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      });
    }
    return;
  }

  if (verdict.address === undefined) {
    await recordDeployEvent(context.db, attempt, {
      type: 'log',
      line:
        `this Target publishes no record for ${desired.hostname.vanity} — ` +
        `point it at ${verdict.url ?? 'this Target’s own address'} by hand`,
    });
    return;
  }

  try {
    await dns.publish(handle, {
      dnsName: desired.hostname.vanity,
      recordType: verdict.address.recordType,
      target: verdict.address.target,
      proxied: verdict.address.proxied,
    });
    const apex = isApexName(
      desired.hostname.vanity,
      context.manifest.dns.zones,
    );
    await recordDeployEvent(context.db, attempt, {
      type: 'log',
      line: apex
        ? `stated ${desired.hostname.vanity} -> ${verdict.address.target}. A ` +
          'bare domain is published once and never re-pointed or removed ' +
          'after that: if this name already answered somewhere else, change ' +
          'it in your DNS provider.'
        : `published ${desired.hostname.vanity} -> ${verdict.address.target}`,
    });
  } catch (cause) {
    await recordDeployEvent(context.db, attempt, {
      type: 'log',
      line: `publishing the DNS record for ${desired.hostname.vanity} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    });
  }
}

export interface DriftReport {
  readonly deployId: number;
  readonly drifted: boolean;
  readonly observedDigest: string | null;
  readonly driftDetail: string | null;
}

export async function observeConverged(
  context: DeployLoopContext,
): Promise<readonly DriftReport[]> {
  const now = context.clock.now();
  const live = await context.db
    .select({ deploy: deploys })
    .from(componentTargetDesired)
    .innerJoin(deploys, eq(deploys.id, componentTargetDesired.desiredDeployId))
    .where(eq(deploys.phase, 'LIVE'));

  const reports = (
    await Promise.all(
      live.map(({ deploy }) => observeOne(context, deploy, now)),
    )
  ).filter((report): report is DriftReport => report !== null);
  return reports;
}

async function observeOne(
  context: DeployLoopContext,
  deploy: Deploy,
  now: Date,
): Promise<DriftReport | null> {
  if (deploy.ref === null || deploy.orphanedAt !== null) return null;
  const subject = await subjectOf(context, deploy);
  if (subject === null) return null;

  let state: ObservedState | null = null;
  try {
    state = await subject.adapter.observe(
      deployTargetOf(subject.target, subject.vessel),
      deploy.ref,
    );
  } catch {
    return null;
  }
  const observed = state?.artifactDigest ?? null;

  if (
    deploy.soakedAt === null &&
    deploy.faultyAt === null &&
    now.getTime() >= deploy.updatedAt.getTime() + DEPLOY_SOAK_MS
  ) {
    await judgeSoak(context, subject, state, now);
  }

  const scheduleArgs = {
    desiredSchedule: subject.component.schedule,
    ...(state?.schedule === undefined
      ? {}
      : { observedSchedule: state.schedule }),
  };
  const drifted = hasDrifted({
    phase: deploy.phase,
    desiredDigest: subject.build.artifactDigest ?? '',
    observedDigest: observed,
    ...scheduleArgs,
    ...(state === null ? {} : { observedPhase: state.phase }),
  });

  const driftDetail = !drifted
    ? null
    : state?.phase === 'FAILED'
      ? (state.detail ?? null)
      : scheduleDrift(scheduleArgs);

  if (
    drifted !== (deploy.driftedAt !== null) ||
    observed !== deploy.observedDigest ||
    driftDetail !== deploy.driftDetail
  ) {
    await context.db
      .update(deploys)
      .set({
        driftedAt: drifted ? now : null,
        observedDigest: observed,
        driftDetail,
        updatedAt: now,
      })
      .where(eq(deploys.id, deploy.id));
  }

  return {
    deployId: deploy.id,
    drifted,
    observedDigest: observed,
    driftDetail,
  };
}

const FAULTY_SENTENCE =
  'the platform reports this release failed after it had passed readiness';

async function judgeSoak(
  context: DeployLoopContext,
  subject: AttemptSubject,
  state: ObservedState | null,
  now: Date,
): Promise<void> {
  const { deploy } = subject;
  if (state?.phase === 'APPLYING' || state?.phase === 'WAITING') return;
  if (
    state === null ||
    state.phase !== 'FAILED' ||
    state.artifactDigest !== (subject.build.artifactDigest ?? '')
  ) {
    await context.db
      .update(deploys)
      .set({ soakedAt: now })
      .where(eq(deploys.id, deploy.id));
    return;
  }

  const reason = state.reason ?? null;
  const diagnosis = {
    reason,
    blame: reason === null ? null : blameFor(reason),
    detail: state.detail ?? FAULTY_SENTENCE,
    debug: state,
  };
  await context.db
    .update(deploys)
    .set({
      reason: diagnosis.reason,
      blame: diagnosis.blame,
      detail: diagnosis.detail,
      debug: diagnosis.debug,
      faultyAt: now,
      updatedAt: now,
    })
    .where(eq(deploys.id, deploy.id));

  const attempt = {
    appId: subject.app.id,
    componentId: subject.component.id,
    deployId: deploy.id,
  };
  await recordDeployEvent(context.db, attempt, {
    type: 'log',
    line: `faulty after readiness: ${diagnosis.detail}`,
  });
  await recordDeployEvent(context.db, attempt, {
    type: 'status',
    phase: 'FAULTY',
    ...(reason === null ? {} : { reason }),
  });
}

async function subjectOf(
  context: DeployLoopContext,
  deploy: Deploy,
): Promise<AttemptSubject | null> {
  const [row] = await context.db
    .select({
      component: components,
      app: apps,
      build: builds,
      target: targets,
      vessel: vessels,
    })
    .from(deploys)
    .innerJoin(components, eq(deploys.componentId, components.id))
    .innerJoin(apps, eq(components.appId, apps.id))
    .innerJoin(builds, eq(deploys.buildId, builds.id))
    .innerJoin(targets, eq(deploys.targetId, targets.id))
    .innerJoin(vessels, eq(targets.vesselId, vessels.id))
    .where(eq(deploys.id, deploy.id));

  if (row === undefined) return null;
  const target = row.target;
  const vessel = row.vessel;
  if (!hasTargetConnection(target) || !hasVesselLocation(vessel)) return null;

  const adapter = context.adapters.deploy(target.adapter);
  if (adapter === null) return null;

  return {
    deploy,
    ...row,
    target,
    vessel,
    adapter,
  };
}

export interface DeployLoopOptions {
  readonly intervals?: LoopIntervals;
  readonly driftIntervalMs?: number;
  readonly signal?: AbortSignal;
  readonly wakeup?: (signal: AbortSignal) => Promise<void>;
  readonly onPass?: (pass: LoopPass) => void;
}

export interface LoopPass {
  readonly applied: readonly AttemptOutcome[];
  readonly drift: readonly DriftReport[];
  readonly unsettled: readonly DeployPhase[];
}

export interface DeployPassOptions {
  readonly observe?: boolean;
}

export async function runDeployPass(
  context: DeployLoopContext,
  options: DeployPassOptions = {},
): Promise<LoopPass> {
  const applied: AttemptOutcome[] = [];
  for (;;) {
    const claimed: Deploy[] = [];
    for (;;) {
      const next = await claimNextDeploy(context);
      if (next === null) break;
      claimed.push(next);
    }
    if (claimed.length === 0) break;
    const outcomes = await Promise.all(
      claimed.map(async (deploy) => {
        const startedAt = Date.now();
        const outcome = await runAttempt(context, deploy);
        reconcilerAttemptDuration.record((Date.now() - startedAt) / 1000, {
          kind: 'deploy',
          outcome: outcome?.phase ?? 'skipped',
        });
        return outcome;
      }),
    );
    for (const outcome of outcomes) {
      if (outcome !== null) applied.push(outcome);
    }
  }

  const driftReports =
    options.observe === false ? null : await observeConverged(context);
  if (driftReports !== null) {
    reconcilerDriftedDeploys.record(
      driftReports.filter((report) => report.drifted).length,
    );
  }

  const unsettled = await unsettledPhases(context);
  reconcilerQueueDepth.record(unsettled.length, { kind: 'deploy' });

  return {
    applied,
    drift: driftReports ?? [],
    unsettled,
  };
}

export async function runDeployLoop(
  context: DeployLoopContext,
  options: DeployLoopOptions = {},
): Promise<void> {
  const intervals = options.intervals ?? DEFAULT_INTERVALS;
  const driftMs = options.driftIntervalMs ?? DEFAULT_DRIFT_INTERVAL_MS;
  let nextDriftAt = 0;

  while (!options.signal?.aborted) {
    const startedAt = context.clock.now().getTime();
    const observe = startedAt >= nextDriftAt;
    if (observe) nextDriftAt = startedAt + driftMs;

    const passWallStartedAt = Date.now();
    const pass = await runDeployPass(context, { observe });
    reconcilerLoopDuration.record((Date.now() - passWallStartedAt) / 1000, {
      loop: 'deploy',
    });
    options.onPass?.(pass);
    if (options.signal?.aborted) return;

    await sleep(intervalFor(pass.unsettled, intervals), options);
  }
}

function sleep(ms: number, options: DeployLoopOptions): Promise<void> {
  return new Promise((resolve) => {
    const controller = new AbortController();
    const done = (): void => {
      clearTimeout(timer);
      controller.abort();
      resolve();
    };
    const timer = setTimeout(done, ms);
    options.signal?.addEventListener('abort', done, { once: true });
    options.wakeup?.(controller.signal).then(done, () => {});
  });
}
