import type { SQL } from 'bun';
import { z } from 'zod';
import {
  type AutomationConsole,
  AutomationConsoleError,
} from './automation-console-rest.ts';
import { observeDependencyCandidate } from './automation-console-source.ts';
import type { GithubApp } from './github-app.ts';
import { githubJanitorReader } from './janitor.ts';
import {
  migrateJanitorLedger,
  PostgresJanitorLedger,
} from './janitor-ledger.ts';
import type { Log } from './log.ts';
import {
  exportWorkflowYaml,
  importWorkflowYaml,
  type WorkflowDefinition,
  workflowDigest,
  workflowSnapshot,
} from './workflow.ts';
import {
  readWorkflowAnalytics,
  readWorkflowAnalyticsTrace,
} from './workflow-analytics.ts';
import {
  dependencyApprovalNode,
  dependencyApprovalWorkflow,
  dependencyCandidate,
  dependencyShadowAdapters,
  dependencyShadowContracts,
  dependencyShadowWorkflow,
} from './workflow-dependency.ts';
import {
  canDispatchWorkflow,
  GENERIC_RUN_PREFIX,
  registerDispatchContracts,
  type WorkflowAgentPolicy,
  workflowDispatchAdapters,
  workflowStarters,
} from './workflow-dispatch.ts';
import {
  migrateWorkflowLedger,
  PostgresWorkflowEngine,
  type WorkflowRun,
} from './workflow-ledger.ts';
import { isDependencyRun, WorkflowReview } from './workflow-review.ts';
import type { DependencyDecision } from './workflow-review-contract.ts';
import { migrateWorkflowSchedules } from './workflow-schedules.ts';
import { WorkflowScheduleConsole } from './workflow-schedules-console.ts';
import { type DependencyTrial, seedDependencyTrial } from './workflow-trial.ts';

const { name, version } = dependencyApprovalWorkflow;
const ACK_NODE = 'human';
const POLL_MS = 2_000;
const definitionSummary = ({
  definition,
  digest,
}: ReturnType<typeof workflowSnapshot>) => ({
  name: definition.name,
  version: definition.version,
  digest,
});

export class PostgresAutomationConsole implements AutomationConsole {
  readonly #contracts = registerDispatchContracts(dependencyShadowContracts());
  readonly #shadow = workflowSnapshot(
    dependencyShadowWorkflow,
    this.#contracts,
  );
  readonly #approval = workflowSnapshot(
    dependencyApprovalWorkflow,
    this.#contracts,
  );
  readonly #review: WorkflowReview;
  readonly #janitor: PostgresJanitorLedger;
  readonly #engine: PostgresWorkflowEngine;
  readonly schedules: WorkflowScheduleConsole;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #active: Promise<void> | undefined;
  #initializing: Promise<void> | undefined;
  #stopped = false;

  constructor(
    private readonly sql: SQL,
    private readonly ready: () => boolean,
    private readonly source: {
      repository: string;
      github: Pick<GithubApp, 'read'> &
        Partial<Pick<GithubApp, 'withRepositorySession'>>;
    } | null,
    private readonly canRun: (owner: string) => boolean,
    private readonly log: Log,
    private readonly workflowAgent?: WorkflowAgentPolicy,
    private readonly trial?: DependencyTrial,
  ) {
    this.#janitor = new PostgresJanitorLedger(sql);
    this.#engine = new PostgresWorkflowEngine(
      sql,
      this.#contracts,
      dependencyShadowAdapters({
        ledger: this.#janitor,
        authorized: canRun,
        reader: source?.github.withRepositorySession
          ? {
              repository: source.repository,
              withReader: githubJanitorReader({
                withRepositorySession: source.github.withRepositorySession.bind(
                  source.github,
                ),
              }),
            }
          : undefined,
      }),
      canRun,
    );
    this.schedules = new WorkflowScheduleConsole({
      sql,
      source,
      canRun,
      log,
      workflowAgent,
      shadowDigest: this.#approval.digest,
      contracts: this.#contracts,
      engine: this.#engine,
      initialize: () => this.#initialize(),
      stopped: () => this.#stopped,
      dispatchEngine: (digest, owner, workflowName) =>
        this.#dispatchEngine(digest, owner, workflowName),
    });
    this.#review = new WorkflowReview(
      this.#engine,
      this.#janitor,
      source && {
        repository: source.repository,
        github: source.github.withRepositorySession
          ? {
              withRepositorySession: source.github.withRepositorySession.bind(
                source.github,
              ),
            }
          : undefined,
      },
      (owner) => !this.#stopped && this.canRun(owner),
    );
  }

  start() {
    if (!this.#timer && !this.#active && !this.#stopped) this.#schedule(0);
  }

  async stop() {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#active;
  }

  async #initialize() {
    if (this.#stopped || !this.ready())
      throw new AutomationConsoleError(503, 'Workflow store is unavailable.');
    this.#initializing ??= (async () => {
      await migrateWorkflowLedger(this.sql);
      await migrateJanitorLedger(this.sql);
      await migrateWorkflowSchedules(this.sql);
      await this.#engine.publish(dependencyShadowWorkflow);
      await this.#engine.publish(dependencyApprovalWorkflow);
      if (
        this.trial &&
        this.trial.repository === this.source?.repository &&
        !this.#stopped
      ) {
        const started = await seedDependencyTrial(
          this.sql,
          this.trial,
          this.#approval.digest,
          this.canRun,
        );
        if (started)
          this.log.info('Dependency shadow trial started', {
            schedules: this.trial.candidates.length,
          });
      }
    })().catch((error) => {
      this.#initializing = undefined;
      throw error;
    });
    await this.#initializing;
    if (this.#stopped)
      throw new AutomationConsoleError(503, 'Workflow console is restarting.');
  }

  #schedule(delay: number) {
    this.#timer = setTimeout(() => {
      this.#active = Promise.allSettled([
        this.#work(),
        this.#workGeneric(),
        this.schedules.work(),
      ])
        .then((results) => {
          if (results.some(({ status }) => status === 'rejected'))
            throw new Error('A workflow worker failed');
        })
        .catch(() => {
          if (!this.#stopped) this.log.warn('A workflow worker will retry.');
        })
        .finally(() => {
          this.#active = undefined;
          if (!this.#stopped) this.#schedule(POLL_MS);
        });
    }, delay);
  }

  async #work() {
    await this.#initialize();
    const reviews = await this.sql<
      { id: string; owner: string; candidate_digest: string }[]
    >`
      SELECT r.id, r.owner, d.candidate_digest FROM mate_workflow_runs r
      JOIN mate_dependency_decisions d ON d.run_id = r.id::text AND d.owner = r.owner
      WHERE r.name = ${name} AND r.version = ${version} AND r.node = ${dependencyApprovalNode}
        AND r.status = 'human' AND d.kind = 'SECURITY_REVIEW'
      ORDER BY d.at LIMIT 20`;
    for (const { id, owner, candidate_digest } of reviews) {
      if (this.#stopped) break;
      if (await this.#engine.blockRevoked(owner, id)) continue;
      await this.#review.resume(owner, id, candidate_digest).catch(() => {
        this.log.warn('A dependency security review will retry.');
      });
    }
    const due = await this.sql<
      (Pick<WorkflowRun, 'id' | 'owner' | 'node'> & { scheduled: boolean })[]
    >`
      SELECT r.id, r.owner,r.node,starts_with(r.request_key,'schedule:') AS scheduled FROM mate_workflow_runs r
      JOIN mate_workflow_versions v USING (name, version)
      WHERE r.name = ${name} AND (v.digest = ${this.#shadow.digest} OR v.digest = ${this.#approval.digest})
        AND r.status IN ('ready', 'timer', 'running') AND r.due_at <= clock_timestamp()
      ORDER BY r.due_at, r.id LIMIT 20`;
    for (const { id, owner, node, scheduled } of due) {
      if (this.#stopped) break;
      const run = await this.#engine.tick(owner, id).catch(() => {
        this.log.warn('A shadow workflow transition failed.');
      });
      if (
        scheduled &&
        node === 'triage' &&
        run &&
        run.node !== node &&
        this.trial?.owner === owner
      ) {
        const parsed = z
          .object({ candidate: dependencyCandidate })
          .safeParse(run.handoff);
        if (!parsed.success) continue;
        const c = parsed.data.candidate;
        const index = this.trial.candidates.findIndex(
          (target) => target.package === c.package && target.to === c.to,
        );
        if (index >= 0 && c.repository === this.trial.repository)
          this.log.info('Dependency shadow observation', {
            candidateIndex: index,
            stage: run.node,
            report: id,
            registry: c.registry,
            license: c.license,
            hooks: c.hooks,
            advisory: c.advisory,
            necessity: c.alternative,
          });
      }
    }
  }

  #dispatchEngine(digest: string, owner: string, workflowName: string) {
    const policy = this.workflowAgent;
    return new PostgresWorkflowEngine(
      this.sql,
      this.#contracts,
      workflowDispatchAdapters(
        digest,
        policy && {
          authorize: (candidate) =>
            this.canRun(owner) && policy.authorize(candidate),
          invoke: policy.invoke,
        },
        workflowName,
      ),
      this.canRun,
    );
  }

  async #workGeneric() {
    await this.#initialize();
    const due = await this.sql<
      (Pick<WorkflowRun, 'id' | 'owner'> & {
        digest: string;
        definition: WorkflowDefinition;
      })[]
    >`
      SELECT r.id, r.owner, v.digest, v.definition FROM mate_workflow_runs r
      JOIN mate_workflow_versions v USING (name, version)
      WHERE starts_with(r.request_key, ${GENERIC_RUN_PREFIX})
        AND r.status IN ('ready', 'timer', 'running') AND r.due_at <= clock_timestamp()
      ORDER BY r.due_at, r.id LIMIT 20`;
    for (const { id, owner, digest, definition } of due) {
      if (this.#stopped) break;
      await this.#dispatchEngine(digest, owner, definition.name)
        .tick(owner, id)
        .catch(() => {
          this.log.warn('A generic workflow transition failed.');
        });
    }
  }

  async run(
    owner: string,
    workflow: string,
    number: number,
    input: unknown,
    key: string,
  ) {
    if (!this.canRun(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
    await this.#initialize();
    const stored = await this.#engine.version(workflow, number);
    if (!stored)
      throw new AutomationConsoleError(404, 'Workflow version not found.');
    if (
      workflow === name ||
      !canDispatchWorkflow(stored.definition, stored.digest, this.workflowAgent)
    ) {
      throw new AutomationConsoleError(
        422,
        'This version uses a reserved, unavailable, or unauthorized handler.',
      );
    }
    try {
      this.#contracts.parse(
        stored.definition.nodes.find(
          (node) => node.id === stored.definition.entry,
        )!.input,
        input,
      );
    } catch {
      throw new AutomationConsoleError(
        422,
        'Input does not match the entry contract.',
      );
    }
    if (this.#stopped || !this.canRun(owner))
      throw new AutomationConsoleError(
        403,
        'Workflow run is no longer authorized.',
      );
    try {
      const run = await this.#dispatchEngine(
        stored.digest,
        owner,
        stored.definition.name,
      ).start({
        owner,
        name: workflow,
        version: number,
        input,
        requestKey: `${GENERIC_RUN_PREFIX}${key}`,
      });
      return {
        id: run.id,
        name: run.name,
        version: run.version,
        status: run.status,
      };
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Workflow request key reused with different input'
      )
        throw new AutomationConsoleError(
          409,
          'That request key has already been used.',
        );
      throw error;
    }
  }

  async #awaitAnalyticsStore() {
    if (this.#stopped || !this.ready() || !this.#initializing)
      throw new AutomationConsoleError(503, 'Workflow store is unavailable.');
    await this.#initializing;
    if (this.#stopped || !this.ready())
      throw new AutomationConsoleError(503, 'Workflow store is unavailable.');
  }

  async analytics(owner: string, days: number) {
    await this.#awaitAnalyticsStore();
    return readWorkflowAnalytics(this.sql, owner, days);
  }

  async analyticsTrace(owner: string, id: string) {
    await this.#awaitAnalyticsStore();
    return readWorkflowAnalyticsTrace(this.sql, owner, id);
  }

  async catalogue(owner: string) {
    await this.#initialize();
    const [versions, runs] = await Promise.all([
      this.sql<
        {
          name: string;
          version: number;
          digest: string;
          definition: WorkflowDefinition;
        }[]
      >`
        SELECT name, version, digest, definition FROM mate_workflow_versions ORDER BY name, version DESC LIMIT 100`,
      this.sql<Pick<WorkflowRun, 'id' | 'name' | 'version' | 'status'>[]>`
        SELECT r.id, r.name, r.version, r.status, a.at AS "startedAt",
          e.data->>'package' AS package, e.data->>'to' AS target
        FROM mate_workflow_runs r
        LEFT JOIN mate_workflow_evidence e ON e.run_id = r.id AND e.node = 'triage' AND e.key = 'source-observation' AND r.name = ${name}
        JOIN mate_workflow_audit a ON a.run_id = r.id AND a.event = 'started'
        WHERE r.owner = ${owner} ORDER BY a.sequence DESC LIMIT 50`,
    ]);
    return {
      starters: workflowStarters(),
      versions: versions.map(({ definition, digest, ...version }) => ({
        ...version,
        digest,
        runnable:
          version.name !== name &&
          canDispatchWorkflow(definition, digest, this.workflowAgent),
      })),
      runs,
      dependencyReportAvailable: Boolean(this.source),
      repository: this.source?.repository ?? null,
    };
  }

  #parse(yaml: string) {
    try {
      const snapshot = workflowSnapshot(
        importWorkflowYaml(yaml),
        this.#contracts,
      );
      if (
        snapshot.definition.name === name &&
        snapshot.digest !== this.#shadow.digest &&
        snapshot.digest !== this.#approval.digest
      ) {
        throw new AutomationConsoleError(
          409,
          'The built-in shadow workflow name is reserved.',
        );
      }
      return snapshot;
    } catch (error) {
      if (error instanceof AutomationConsoleError) throw error;
      throw new AutomationConsoleError(
        400,
        'Invalid workflow YAML or unknown handoff contract.',
      );
    }
  }

  validate(yaml: string) {
    return definitionSummary(this.#parse(yaml));
  }

  async publish(yaml: string) {
    const snapshot = this.#parse(yaml);
    await this.#initialize();
    try {
      return definitionSummary(await this.#engine.publish(snapshot.definition));
    } catch (error) {
      if (
        error instanceof Error &&
        error.message ===
          'Workflow version already published with different content'
      ) {
        throw new AutomationConsoleError(
          409,
          'That workflow version already has different content.',
        );
      }
      throw error;
    }
  }

  async export(workflow: string, number: number) {
    await this.#initialize();
    const [stored] = await this.sql<
      { definition: WorkflowDefinition; digest: string }[]
    >`
      SELECT definition, digest FROM mate_workflow_versions WHERE name = ${workflow} AND version = ${number}`;
    return stored
      ? {
          yaml: exportWorkflowYaml(stored.definition),
          digest: stored.digest,
          inputSchema: this.#contracts.schema(
            stored.definition.nodes.find(
              (node) => node.id === stored.definition.entry,
            )!.input,
          ),
        }
      : null;
  }

  async detail(owner: string, id: string) {
    await this.#initialize();
    const run = await this.#engine.get(owner, id);
    if (!run) return null;
    const [history, attempts, evidence, trace] = await Promise.all([
      this.#engine.history(owner, id),
      this.#engine.attempts(owner, id),
      this.#engine.evidence(owner, id),
      this.#engine.trace(owner, id),
    ]);
    const [generic] =
      run.status === 'human'
        ? await this.sql<{ definition: WorkflowDefinition }[]>`
      SELECT v.definition FROM mate_workflow_runs r JOIN mate_workflow_versions v USING (name, version)
      WHERE r.owner = ${owner} AND r.id = ${id} AND starts_with(r.request_key, ${GENERIC_RUN_PREFIX})`
        : [];
    const human = generic?.definition.nodes.find(
      (node) => node.id === run.node,
    );
    return {
      run,
      history,
      attempts,
      trace,
      evidence,
      dependencyReview: isDependencyRun(run)
        ? await this.#review.detail(run)
        : null,
      humanSignal:
        human?.kind === 'human'
          ? {
              node: human.id,
              schema: this.#contracts.schema(human.signal ?? human.output),
            }
          : null,
      acknowledgmentAvailable:
        isDependencyRun(run) && run.node === ACK_NODE && run.status === 'human',
    };
  }

  async signal(
    owner: string,
    id: string,
    node: string,
    output: unknown,
    requestKey: string,
  ) {
    if (!this.canRun(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
    await this.#initialize();
    const [generic] = await this.sql<
      { digest: string; definition: WorkflowDefinition }[]
    >`
      SELECT v.digest, v.definition FROM mate_workflow_runs r
      JOIN mate_workflow_versions v USING (name, version)
      WHERE r.owner = ${owner} AND r.id = ${id} AND starts_with(r.request_key, ${GENERIC_RUN_PREFIX})`;
    if (!generic)
      throw new AutomationConsoleError(404, 'Generic workflow run not found.');
    const target = generic.definition.nodes.find(
      (candidate) => candidate.id === node,
    );
    if (target?.kind !== 'human')
      throw new AutomationConsoleError(422, 'Unknown human node.');
    try {
      this.#contracts.parse(target.signal ?? target.output, output);
    } catch {
      throw new AutomationConsoleError(
        422,
        'Output does not match the human signal contract.',
      );
    }
    if (this.#stopped || !this.canRun(owner))
      throw new AutomationConsoleError(
        403,
        'Workflow signal is no longer authorized.',
      );
    try {
      await this.#dispatchEngine(
        generic.digest,
        owner,
        generic.definition.name,
      ).signal({
        owner,
        runId: id,
        node,
        output,
        requestKey,
        actor: owner,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        [
          'Workflow is not waiting at that human node',
          'Workflow human node already resolved',
        ].includes(error.message)
      ) {
        throw new AutomationConsoleError(
          409,
          'The run is not waiting at that human node.',
        );
      }
      throw error;
    }
    return { id };
  }

  async acknowledge(owner: string, id: string, requestKey: string) {
    await this.#initialize();
    if (!this.canRun(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
    const run = await this.#engine.get(owner, id);
    if (!run || !isDependencyRun(run))
      throw new AutomationConsoleError(404, 'Shadow run not found.');
    try {
      await this.#engine.signal({
        owner,
        runId: id,
        node: ACK_NODE,
        requestKey,
        actor: owner,
        output: { acknowledgment: 'recorded' },
      });
    } catch (error) {
      if (
        error instanceof Error &&
        [
          'Workflow is not waiting at that human node',
          'Workflow human node already resolved',
        ].includes(error.message)
      ) {
        throw new AutomationConsoleError(
          409,
          'The run is not waiting for acknowledgment.',
        );
      }
      throw error;
    }
    return { id };
  }

  async recordDependencyDecision(
    owner: string,
    id: string,
    decision: DependencyDecision,
  ) {
    await this.#initialize();
    return this.#review.record(owner, id, decision);
  }

  async dependencyReport(
    owner: string,
    repository: string,
    pkg: string,
    to: string,
    requestKey: string,
  ) {
    await this.#initialize();
    if (!this.source)
      throw new AutomationConsoleError(
        503,
        'Repository reporting is not configured.',
      );
    if (!this.canRun(owner) || repository !== this.source.repository) {
      throw new AutomationConsoleError(
        403,
        'That repository is not enabled for shadow reporting.',
      );
    }
    const [existing] = await this.sql<
      (Pick<WorkflowRun, 'id' | 'name' | 'version' | 'status'> & {
        candidate: unknown;
      })[]
    >`
      SELECT r.id, r.name, r.version, r.status, h.data AS candidate
      FROM mate_workflow_runs r LEFT JOIN mate_workflow_handoffs h
        ON h.run_id = r.id AND h.node = 'triage' AND h.phase = 'input'
      WHERE r.owner = ${owner} AND r.request_key = ${requestKey}`;
    if (existing) {
      const candidate = dependencyCandidate.safeParse(existing.candidate);
      if (
        existing.name !== name ||
        (existing.version !== version &&
          existing.version !== dependencyShadowWorkflow.version) ||
        !candidate.success ||
        candidate.data.repository !== repository ||
        candidate.data.package !== pkg ||
        candidate.data.to !== to
      ) {
        throw new AutomationConsoleError(
          409,
          'That request key has already been used.',
        );
      }
      if (candidate.data.evidence.sourceCommit) {
        await this.#janitor.pinSource(
          owner,
          existing.id,
          workflowDigest(candidate.data),
          candidate.data.evidence.sourceCommit,
        );
      }
      return {
        id: existing.id,
        name,
        version: existing.version,
        status: existing.status,
      };
    }
    const observed = await observeDependencyCandidate(
      this.source.github,
      repository,
      pkg,
      to,
    ).catch(() => {
      throw new AutomationConsoleError(
        502,
        'The configured repository could not be read at a pinned revision.',
      );
    });
    if (!observed)
      throw new AutomationConsoleError(
        422,
        'A supported direct npm dependency with a lower exact release was not found.',
      );
    if (this.#stopped || !this.canRun(owner))
      throw new AutomationConsoleError(
        503,
        'The shadow report could not be queued.',
      );
    try {
      return await this.sql.begin(async (tx) => {
        const run = await this.#engine.start(
          {
            owner,
            requestKey,
            name,
            version,
            input: observed.candidate,
            observation: observed.observation,
          },
          tx,
        );
        await new PostgresJanitorLedger(tx).pinSource(
          owner,
          run.id,
          workflowDigest(observed.candidate),
          observed.commit,
        );
        return { id: run.id, name, version, status: run.status };
      });
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === 'Workflow request key reused with different input'
      ) {
        throw new AutomationConsoleError(
          409,
          'That request key has already been used.',
        );
      }
      throw error;
    }
  }
}
