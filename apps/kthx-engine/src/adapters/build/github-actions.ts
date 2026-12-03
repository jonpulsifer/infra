import type { RegistryFlavour } from '../../domain/artifact-name.ts';
import type { RepositoryRef } from '../../domain/repository.ts';
import {
  CALLER_WORKFLOW_FILE,
  correlatedRunName,
  isCorrelatedRunName,
} from '../../integrations/github/config-pr.ts';
import type {
  BuildAdapter,
  BuildEvent,
  BuildHandle,
  BuildLevel,
  BuildResult,
  BuildSource,
  BuildSpec,
  LogFidelity,
} from './contract.ts';
import type { BuildRouteDescriptor } from './descriptor.ts';
import { parseBuildReport } from './report.ts';
import {
  buildFailed,
  buildSucceeded,
  DEFAULT_BUILD_TIMEOUT_MS,
  deadlineFrom,
  type PollingOptions,
} from './route.ts';

export interface ActionsRun {
  readonly id: number;
  readonly name: string | null;
  readonly status: string;
  readonly conclusion: string | null;
  readonly htmlUrl: string | null;
}

export interface ActionsJob {
  readonly id: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly steps?: readonly {
    readonly name: string;
    readonly status: string;
    readonly conclusion: string | null;
  }[];
}

export interface ActionsHost {
  installationFor(fullName: string): Promise<RepositoryRef>;
  repository(
    ref: RepositoryRef,
    fullName: string,
  ): Promise<{ readonly defaultBranch: string }>;
  dispatchWorkflow(
    ref: RepositoryRef,
    fullName: string,
    input: {
      readonly workflow: string;
      readonly branch: string;
      readonly inputs: Readonly<Record<string, string>>;
    },
  ): Promise<void>;
  workflowRuns(
    ref: RepositoryRef,
    fullName: string,
    input: { readonly workflow: string; readonly branch: string },
  ): Promise<readonly ActionsRun[]>;
  workflowRun(
    ref: RepositoryRef,
    fullName: string,
    runId: number,
  ): Promise<{
    readonly id: number;
    readonly status: string;
    readonly conclusion: string | null;
  } | null>;
  cancelRun(ref: RepositoryRef, fullName: string, runId: number): Promise<void>;
  runJobs(
    ref: RepositoryRef,
    fullName: string,
    runId: number,
  ): Promise<readonly ActionsJob[]>;
  jobLog(
    ref: RepositoryRef,
    fullName: string,
    jobId: number,
  ): Promise<string | null>;
}

export interface GitHubActionsRouteOptions extends PollingOptions {
  readonly name: string;
  readonly host: ActionsHost;
  readonly buildWorkflow: string;
  readonly zeroConfigFrontend: string;
  readonly signer: string;
  readonly attestor: string;
  readonly sealPublicKey?: string;
  readonly correlation?: () => string;
  readonly discoveryMs?: number;
}

export function reusableWorkflowRepository(reference: string): string {
  const match = /^([^/@\s]+\/[^/@\s]+)\/\.github\/workflows\/[^@\s]+@/.exec(
    reference,
  );
  if (match === null) {
    throw new TypeError(`not a reusable workflow reference: ${reference}`);
  }
  return match[1] as string;
}

export interface BuildRequestSpec {
  readonly bundleDigest: string;
  readonly origin: BuildSource['origin'];
  readonly artifactType: BuildSpec['artifactType'];
  readonly kind: BuildSpec['kind'];
  readonly platform: BuildSpec['platform'];
  readonly destinations: readonly string[];
  readonly tags: readonly string[];
  readonly buildArgs: Readonly<Record<string, string>>;
  readonly outputDirectory: string | null;
  readonly vercelFramework: string | null;
  readonly zeroConfigFrontend: string;
  readonly signer: string;
  readonly attestor: string;
  readonly sealedRegistryAuth?: string;
  readonly sealedBuildSecrets?: string;
}

export class GitHubActionsBuildRoute implements BuildAdapter {
  readonly name: string;
  readonly logFidelity: LogFidelity = 'LIVE_STATUS';
  readonly provenanceBuilderId =
    'https://github.com/actions/runner/github-hosted';
  readonly carriesHeldSecret: boolean;
  readonly selfAuthorizedRegistries: readonly RegistryFlavour[] = [
    'ghcr',
    'artifactRegistry',
  ];
  readonly buildLevel: BuildLevel = 2;

  private readonly platformRepository: string;

  constructor(private readonly options: GitHubActionsRouteOptions) {
    this.name = options.name;
    this.platformRepository = reusableWorkflowRepository(options.buildWorkflow);
    this.carriesHeldSecret = options.sealPublicKey !== undefined;
  }

  async cancel(handle: BuildHandle): Promise<void> {
    const run = runAt(handle.runUrl);
    if (run === null) {
      throw new Error(
        'the host reported no address for this run, so there is nothing to cancel it by',
      );
    }
    const ref = await this.options.host.installationFor(run.repository);
    await this.options.host.cancelRun(ref, run.repository, run.id);
  }

  async *build(
    source: BuildSource,
    spec: BuildSpec,
    dispatchId?: string,
  ): AsyncGenerator<BuildEvent, BuildResult, void> {
    const now = this.options.now ?? (() => new Date());
    const logs = { backend: this.name, fidelity: this.logFidelity } as const;
    const { host } = this.options;

    const candidates =
      source.origin.type === 'repo' &&
      source.origin.repository !== this.platformRepository
        ? [source.origin.repository, this.platformRepository]
        : [this.platformRepository];

    const correlation =
      dispatchId ?? (this.options.correlation ?? (() => crypto.randomUUID()))();

    let sealedRegistryAuth: string | undefined;
    let sealedBuildSecrets: string | undefined;
    if (spec.registryAuth.length > 0 || spec.buildSecrets.length > 0) {
      if (this.options.sealPublicKey === undefined) {
        throw new TypeError(
          'build received a held secret but this route has no sealPublicKey configured',
        );
      }
      if (spec.registryAuth.length > 0) {
        sealedRegistryAuth = await sealForRun(
          spec.registryAuth,
          this.options.sealPublicKey,
        );
      }
      if (spec.buildSecrets.length > 0) {
        sealedBuildSecrets = await sealForRun(
          spec.buildSecrets,
          this.options.sealPublicKey,
        );
      }
    }

    const request: BuildRequestSpec = {
      bundleDigest: source.bundleDigest,
      origin: source.origin,
      artifactType: spec.artifactType,
      kind: spec.kind,
      platform: spec.platform,
      destinations: spec.destinations,
      tags: spec.tags,
      buildArgs: spec.buildArgs,
      outputDirectory: spec.outputDirectory,
      vercelFramework: spec.vercelFramework,
      zeroConfigFrontend: this.options.zeroConfigFrontend,
      signer: this.options.signer,
      attestor: this.options.attestor,
      ...(sealedRegistryAuth !== undefined ? { sealedRegistryAuth } : {}),
      ...(sealedBuildSecrets !== undefined ? { sealedBuildSecrets } : {}),
    };

    let repository: string | null = null;
    let ref: RepositoryRef | null = null;
    let branch = '';
    let workflow = '';
    let detail = '';
    for (const candidate of candidates) {
      let candidateRef: RepositoryRef;
      let candidateBranch: string;
      try {
        candidateRef = await host.installationFor(candidate);
        candidateBranch = (await host.repository(candidateRef, candidate))
          .defaultBranch;
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
        yield {
          type: 'log',
          at: now(),
          line: `could not dispatch ${CALLER_WORKFLOW_FILE} in ${candidate}: ${detail}`,
        };
        continue;
      }
      try {
        await host.dispatchWorkflow(candidateRef, candidate, {
          workflow: CALLER_WORKFLOW_FILE,
          branch: candidateBranch,
          inputs: { spec: JSON.stringify(request), correlation },
        });
        repository = candidate;
        ref = candidateRef;
        branch = candidateBranch;
        workflow = CALLER_WORKFLOW_FILE;
        break;
      } catch (error) {
        detail = error instanceof Error ? error.message : String(error);
        yield {
          type: 'log',
          at: now(),
          line: `could not dispatch ${CALLER_WORKFLOW_FILE} in ${candidate}: ${detail}`,
        };
      }
    }
    if (ref === null || repository === null) {
      return buildFailed(
        logs,
        'TARGET_UNREACHABLE',
        `could not dispatch ${CALLER_WORKFLOW_FILE} in ${candidates.join(' or ')}: ${detail}`,
        { repositories: candidates, workflows: [CALLER_WORKFLOW_FILE] },
      );
    }

    const runName = correlatedRunName(correlation);
    yield {
      type: 'log',
      at: now(),
      line: `dispatched ${workflow} in ${repository} on ${branch} as “${runName}”`,
    };

    const discovery = deadlineFrom({
      ...this.options,
      timeoutMs:
        this.options.discoveryMs ??
        this.options.timeoutMs ??
        DEFAULT_BUILD_TIMEOUT_MS,
    });
    let run: ActionsRun | null = null;
    let lookupFailure: string | null = null;
    while (run === null) {
      if (discovery.expired()) {
        const complaint =
          lookupFailure === null
            ? `no run named “${runName}” appeared in ${repository}`
            : `the lookup for run “${runName}” in ${repository} kept failing: ${lookupFailure}`;
        yield { type: 'log', at: now(), line: complaint };
        return buildFailed(
          logs,
          'TARGET_UNREACHABLE',
          `the workflow was dispatched but ${complaint}`,
          { repository, workflow, runName },
        );
      }
      await discovery.tick();
      try {
        const runs = await host.workflowRuns(ref, repository, {
          workflow,
          branch,
        });
        run =
          runs.find((candidate) =>
            isCorrelatedRunName(candidate.name, correlation),
          ) ?? null;
        lookupFailure = null;
      } catch (error) {
        lookupFailure = error instanceof Error ? error.message : String(error);
        yield {
          type: 'log',
          at: now(),
          line: `the dispatch succeeded and the lookup for its run did not; retrying: ${lookupFailure}`,
        };
      }
    }

    yield { type: 'log', at: now(), line: `run ${run.id} started` };

    if (run.htmlUrl) {
      yield { type: 'runner', at: now(), url: run.htmlUrl };
    }

    const budget = deadlineFrom(this.options);
    const seen = new Set<string>();
    let conclusion: string | null = null;
    let jobs: readonly ActionsJob[] = [];

    for (;;) {
      try {
        jobs = await host.runJobs(ref, repository, run.id);
        for (const event of stepEvents(jobs, seen, now())) yield event;

        const current = await host.workflowRun(ref, repository, run.id);
        if (current !== null && current.status === 'completed') {
          conclusion = current.conclusion;
          break;
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        yield {
          type: 'log',
          at: now(),
          line: `the status of run ${run.id} could not be read; retrying: ${detail}`,
        };
      }
      if (budget.expired()) {
        yield {
          type: 'log',
          at: now(),
          line: `run ${run.id} did not finish within the build budget; cancelling it`,
        };
        await host.cancelRun(ref, repository, run.id).catch(() => {});
        return buildFailed(
          logs,
          'TIMEOUT',
          `run ${run.id} in ${repository} did not finish within the build budget`,
          { runId: run.id },
        );
      }
      await budget.tick();
    }

    let log = '';
    for (const job of jobs) {
      let text: string | null;
      try {
        text = await host.jobLog(ref, repository, job.id);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        yield {
          type: 'log',
          at: now(),
          line: `could not read the log of job ${job.id}: ${detail}`,
        };
        return buildFailed(
          logs,
          'TARGET_UNREACHABLE',
          `run ${run.id} in ${repository} concluded ${conclusion ?? 'without a conclusion'} but its log could not be read, and a build reports what it built in its log: ${detail}`,
          { runId: run.id, jobId: job.id, conclusion },
        );
      }
      if (text === null) continue;
      log += text;
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        yield { type: 'log', at: now(), line, step: job.name };
      }
    }

    if (conclusion === 'cancelled') {
      return buildFailed(
        logs,
        'TIMEOUT',
        `run ${run.id} in ${repository} was cancelled`,
        { runId: run.id, conclusion },
      );
    }

    if (conclusion !== 'success') {
      const scaffolding = failedScaffoldingStep(jobs);
      if (scaffolding !== null) {
        return buildFailed(
          logs,
          'ARTIFACT_UNAVAILABLE',
          `run ${run.id} in ${repository} failed in “${scaffolding}”, a step of kthx's own build workflow rather than of the App's build`,
          { runId: run.id, conclusion, step: scaffolding },
        );
      }
      return buildFailed(
        logs,
        'BUILD_FAILED',
        `run ${run.id} in ${repository} concluded ${conclusion ?? 'without a conclusion'}`,
        { runId: run.id, conclusion },
      );
    }

    const report = parseBuildReport(log);
    if (report === null) {
      return buildFailed(
        logs,
        'INTERNAL',
        `run ${run.id} in ${repository} succeeded but reported no artifact`,
        { runId: run.id },
      );
    }

    return buildSucceeded({
      source,
      spec,
      logs,
      level: this.buildLevel,
      report,
    });
  }
}

export async function sealForRun(
  payload: unknown,
  sealPublicKey: string,
): Promise<string> {
  const publicKey = await crypto.subtle.importKey(
    'spki',
    spkiPemToDer(sealPublicKey),
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt'],
  );

  const aesKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    aesKey,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  const rawKey = await crypto.subtle.exportKey('raw', aesKey);
  const wrappedKey = await crypto.subtle.encrypt(
    { name: 'RSA-OAEP' },
    publicKey,
    rawKey,
  );

  const envelope = {
    k: Buffer.from(wrappedKey).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
    c: Buffer.from(ciphertext).toString('base64'),
  };
  return Buffer.from(JSON.stringify(envelope)).toString('base64');
}

function spkiPemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(/-{5}BEGIN PUBLIC KEY-{5}/, '')
    .replace(/-{5}END PUBLIC KEY-{5}/, '')
    .replace(/\s+/g, '');
  return new Uint8Array(Buffer.from(body, 'base64'));
}

export const DEVELOPER_BUILD_STEP = 'Build and push';

function runAt(
  url: string | null,
): { readonly repository: string; readonly id: number } | null {
  if (url === null) return null;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = /^\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)(?:\/|$)/.exec(
    pathname,
  );
  if (match === null) return null;
  return { repository: match[1] as string, id: Number(match[2]) };
}

function failedScaffoldingStep(jobs: readonly ActionsJob[]): string | null {
  let scaffolding: string | null = null;
  for (const job of jobs) {
    for (const step of job.steps ?? []) {
      if (stepState(step.status, step.conclusion) !== 'FAILED') continue;
      if (step.name === DEVELOPER_BUILD_STEP) return null;
      scaffolding ??= step.name;
    }
  }
  return scaffolding;
}

function stepEvents(
  jobs: readonly ActionsJob[],
  seen: Set<string>,
  at: Date,
): BuildEvent[] {
  const events: BuildEvent[] = [];
  for (const job of jobs) {
    for (const step of job.steps ?? []) {
      const state = stepState(step.status, step.conclusion);
      if (state === null) continue;
      const key = `${job.name}/${step.name}/${state}`;
      if (seen.has(key)) continue;
      seen.add(key);
      events.push({
        type: 'step',
        at,
        step: `${job.name} / ${step.name}`,
        state,
      });
    }
  }
  return events;
}

function stepState(
  status: string,
  conclusion: string | null,
): 'RUNNING' | 'SUCCEEDED' | 'FAILED' | null {
  if (status === 'in_progress') return 'RUNNING';
  if (status !== 'completed') return null;
  if (conclusion === 'skipped') return null;
  return conclusion === 'success' ? 'SUCCEEDED' : 'FAILED';
}

import { githubActionsConfigSchema } from '../../config/build-route-schemas.ts';

export const githubActionsDescriptor = {
  kind: 'github-actions',
  displayName: 'GitHub Actions',
  logo: 'github',
  buildLevel: 2,
  configSchema: githubActionsConfigSchema,
  create(config, context) {
    const workflow = context.manifest.github.buildWorkflow;
    if (context.app === null || workflow === null) return null;
    return new GitHubActionsBuildRoute({
      name: config.name,
      host: context.app,
      buildWorkflow: workflow,
      zeroConfigFrontend: context.manifest.build.zeroConfigFrontend,
      signer: context.manifest.supplyChain.signer,
      attestor: context.manifest.supplyChain.attestor ?? '',
      sealPublicKey: config.sealPublicKey,
    });
  },
} satisfies BuildRouteDescriptor;
