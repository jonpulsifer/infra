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
  dependencyShadowAdapters,
  dependencyShadowContracts,
  dependencyShadowWorkflow,
} from './workflow-dependency.ts';
import {
  migrateWorkflowLedger,
  PostgresWorkflowEngine,
  type WorkflowRun,
} from './workflow-ledger.ts';

const { name, version } = dependencyShadowWorkflow;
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
  readonly #contracts = dependencyShadowContracts();
  readonly #shadow = workflowSnapshot(
    dependencyShadowWorkflow,
    this.#contracts,
  );
  readonly #janitor: PostgresJanitorLedger;
  readonly #engine: PostgresWorkflowEngine;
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
  ) {
    this.#janitor = new PostgresJanitorLedger(sql);
    this.#engine = new PostgresWorkflowEngine(
      sql,
      this.#contracts,
      dependencyShadowAdapters({
        ledger: this.#janitor,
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
      await this.#engine.publish(dependencyShadowWorkflow);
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
      this.#active = this.#work()
        .catch(() => {
          if (!this.#stopped)
            this.log.warn('The shadow workflow worker will retry.');
        })
        .finally(() => {
          this.#active = undefined;
          if (!this.#stopped) this.#schedule(POLL_MS);
        });
    }, delay);
  }

  async #work() {
    await this.#initialize();
    // Only the shipped, digest-pinned shadow definition is ever dispatched.
    const due = await this.sql<Pick<WorkflowRun, 'id' | 'owner'>[]>`
      SELECT r.id, r.owner FROM mate_workflow_runs r
      JOIN mate_workflow_versions v USING (name, version)
      WHERE r.name = ${name} AND r.version = ${version} AND v.digest = ${this.#shadow.digest}
        AND r.status IN ('ready', 'timer', 'running') AND r.due_at <= clock_timestamp()
      ORDER BY r.due_at, r.id LIMIT 20`;
    for (const { id, owner } of due) {
      if (this.#stopped) break;
      await this.#engine.tick(owner, id).catch(() => {
        this.log.warn('A shadow workflow transition failed.');
      });
    }
  }

  async catalogue(owner: string) {
    await this.#initialize();
    const [versions, runs] = await Promise.all([
      this.sql<{ name: string; version: number; digest: string }[]>`
        SELECT name, version, digest FROM mate_workflow_versions ORDER BY name, version DESC LIMIT 100`,
      this.sql<Pick<WorkflowRun, 'id' | 'name' | 'version' | 'status'>[]>`
        SELECT r.id, r.name, r.version, r.status FROM mate_workflow_runs r
        JOIN mate_workflow_audit a ON a.run_id = r.id AND a.event = 'started'
        WHERE r.owner = ${owner} ORDER BY a.sequence DESC LIMIT 50`,
    ]);
    return {
      versions,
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
        snapshot.digest !== this.#shadow.digest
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
      ? { yaml: exportWorkflowYaml(stored.definition), digest: stored.digest }
      : null;
  }

  async detail(owner: string, id: string) {
    await this.#initialize();
    const run = await this.#engine.get(owner, id);
    if (!run) return null;
    const [history, attempts, evidence] = await Promise.all([
      this.#engine.history(owner, id),
      this.#engine.attempts(owner, id),
      this.#engine.evidence(owner, id),
    ]);
    return {
      run,
      history,
      attempts,
      evidence,
      acknowledgmentAvailable:
        run.name === name &&
        run.version === version &&
        run.node === ACK_NODE &&
        run.status === 'human',
    };
  }

  async acknowledge(owner: string, id: string, requestKey: string) {
    await this.#initialize();
    if (!this.canRun(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
    const run = await this.#engine.get(owner, id);
    if (!run || run.name !== name || run.version !== version)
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
      SELECT id, name, version, status,
        COALESCE(handoff->'candidate', handoff) AS candidate
      FROM mate_workflow_runs WHERE owner = ${owner} AND request_key = ${requestKey}`;
    if (existing) {
      const candidate = z
        .object({ repository: z.string(), package: z.string(), to: z.string() })
        .safeParse(existing.candidate);
      if (
        existing.name !== name ||
        existing.version !== version ||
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
      return { id: existing.id, name, version, status: existing.status };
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
      const run = await this.#engine.start({
        owner,
        requestKey,
        name,
        version,
        input: observed.candidate,
      });
      // The source adapter returns the immutable commit as observed.commit.
      // A missing pin (including an interrupted start) fails Janitor closed.
      await this.#janitor.pinSource(
        owner,
        run.id,
        workflowDigest(observed.candidate),
        observed.commit,
      );
      return { id: run.id, name, version, status: run.status };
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
