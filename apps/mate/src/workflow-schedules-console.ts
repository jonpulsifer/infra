import type { SQL } from 'bun';
import { AutomationConsoleError } from './automation-console-rest.ts';
import { observeDependencyCandidate } from './automation-console-source.ts';
import { type GithubApp, GithubAppError } from './github-app.ts';
import { PostgresJanitorLedger } from './janitor-ledger.ts';
import type { Log } from './log.ts';
import {
  type WorkflowContracts,
  type WorkflowDefinition,
  workflowDigest,
} from './workflow.ts';
import { dependencyApprovalWorkflow } from './workflow-dependency.ts';
import {
  canDispatchWorkflow,
  type WorkflowAgentPolicy,
} from './workflow-dispatch.ts';
import type { PostgresWorkflowEngine } from './workflow-ledger.ts';
import {
  type SchedulePin,
  type ScheduleSpec,
  type ScheduleUpdate,
  scheduleRevocation,
  WorkflowSchedules,
} from './workflow-schedules.ts';

const { name, version } = dependencyApprovalWorkflow;

export class WorkflowScheduleConsole {
  readonly #schedules: WorkflowSchedules;

  constructor(
    private readonly deps: {
      sql: SQL;
      source: { repository: string; github: Pick<GithubApp, 'read'> } | null;
      canRun: (owner: string) => boolean;
      log: Log;
      workflowAgent: WorkflowAgentPolicy | undefined;
      shadowDigest: string;
      contracts: WorkflowContracts;
      engine: PostgresWorkflowEngine;
      initialize: () => Promise<void>;
      stopped: () => boolean;
      dispatchEngine: (
        digest: string,
        owner: string,
        workflowName: string,
      ) => PostgresWorkflowEngine;
    },
  ) {
    this.#schedules = new WorkflowSchedules(deps.sql);
  }

  #authorizeSchedule(owner: string) {
    if (this.deps.stopped() || !this.deps.canRun(owner))
      throw new AutomationConsoleError(403, 'Crew superadmin required.');
  }

  async #schedulePin(target: ScheduleSpec['target']): Promise<SchedulePin> {
    if (target.kind === 'workflow') {
      const stored = await this.deps.engine.version(
        target.name,
        target.version,
      );
      if (!stored)
        throw new AutomationConsoleError(404, 'Workflow version not found.');
      if (
        target.name === name ||
        !canDispatchWorkflow(
          stored.definition,
          stored.digest,
          this.deps.workflowAgent,
        )
      )
        throw new AutomationConsoleError(
          422,
          'This version uses a reserved, unavailable, or unauthorized handler.',
        );
      try {
        this.deps.contracts.parse(
          stored.definition.nodes.find(
            (node) => node.id === stored.definition.entry,
          )!.input,
          target.input,
        );
      } catch {
        throw new AutomationConsoleError(
          422,
          'Input does not match the entry contract.',
        );
      }
      return { digest: stored.digest, input: target.input };
    }
    if (!this.deps.source || target.repository !== this.deps.source.repository)
      throw new AutomationConsoleError(
        403,
        'That repository is not enabled for shadow reporting.',
      );
    const observed = await observeDependencyCandidate(
      this.deps.source.github,
      target.repository,
      target.package,
      target.to,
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
    return {
      digest: this.deps.shadowDigest,
      input: observed.candidate,
      commit: observed.commit,
      observation: observed.observation,
    };
  }

  async list(owner: string) {
    this.#authorizeSchedule(owner);
    await this.deps.initialize();
    this.#authorizeSchedule(owner);
    return this.#schedules.list(owner);
  }

  async create(owner: string, spec: ScheduleSpec) {
    this.#authorizeSchedule(owner);
    await this.deps.initialize();
    this.#authorizeSchedule(owner);
    const pin = await this.#schedulePin(spec.target);
    return this.#schedules.create(owner, spec, pin, () =>
      this.#authorizeSchedule(owner),
    );
  }

  async update(owner: string, id: string, change: ScheduleUpdate) {
    this.#authorizeSchedule(owner);
    await this.deps.initialize();
    const existing = await this.#schedules.isEditable(owner, id);
    if (!existing) return null;
    this.#authorizeSchedule(owner);
    const pin =
      'target' in change ? await this.#schedulePin(change.target) : undefined;
    return this.#schedules.update(owner, id, change, pin, () =>
      this.#authorizeSchedule(owner),
    );
  }

  async delete(owner: string, id: string) {
    this.#authorizeSchedule(owner);
    await this.deps.initialize();
    return this.#schedules.delete(owner, id, () =>
      this.#authorizeSchedule(owner),
    );
  }

  async work() {
    await this.deps.initialize();
    if (this.deps.stopped()) return;
    await this.#schedules.revoke(this.deps.canRun);
    if (this.deps.stopped()) return;
    const result = await this.#schedules.work(
      async ({ owner, target, pin }) => {
        if (this.deps.stopped())
          throw new Error('Workflow console is restarting.');
        if (!this.deps.canRun(owner))
          return { revoke: scheduleRevocation.owner };
        if (target.kind === 'workflow') return pin;
        if (
          !this.deps.source ||
          target.repository !== this.deps.source.repository ||
          pin.digest !== this.deps.shadowDigest
        )
          return { revoke: scheduleRevocation.source };
        try {
          const observed = await observeDependencyCandidate(
            this.deps.source.github,
            target.repository,
            target.package,
            target.to,
          );
          return observed
            ? {
                digest: pin.digest,
                input: observed.candidate,
                commit: observed.commit,
                observation: observed.observation,
              }
            : { revoke: scheduleRevocation.candidate };
        } catch (error) {
          if (error instanceof GithubAppError && error.kind === 'access')
            return { revoke: scheduleRevocation.access };
          throw error;
        }
      },
      async (tx, { owner, target }, pin, requestKey) => {
        if (this.deps.stopped())
          throw new Error('Workflow console is restarting.');
        if (!this.deps.canRun(owner))
          return { revoke: scheduleRevocation.owner };
        if (target.kind === 'workflow') {
          const [stored] = await tx<
            { definition: WorkflowDefinition; digest: string }[]
          >`SELECT definition, digest FROM mate_workflow_versions
          WHERE name = ${target.name} AND version = ${target.version}`;
          if (
            !stored ||
            target.name === name ||
            stored.digest !== pin.digest ||
            !canDispatchWorkflow(
              stored.definition,
              stored.digest,
              this.deps.workflowAgent,
            )
          )
            return { revoke: scheduleRevocation.workflow };
          if (this.deps.stopped())
            throw new Error('Workflow console is restarting.');
          if (!this.deps.canRun(owner))
            return { revoke: scheduleRevocation.owner };
          const run = await this.deps
            .dispatchEngine(pin.digest, owner, stored.definition.name)
            .start(
              {
                owner,
                requestKey,
                name: target.name,
                version: target.version,
                input: pin.input,
              },
              tx,
            );
          return run.id;
        }
        if (!pin.commit) return { revoke: scheduleRevocation.source };
        const run = await this.deps.engine.start(
          {
            owner,
            requestKey,
            name,
            version,
            input: pin.input,
            ...(pin.observation && { observation: pin.observation }),
          },
          tx,
        );
        await new PostgresJanitorLedger(tx).pinSource(
          owner,
          run.id,
          workflowDigest(pin.input),
          pin.commit,
        );
        return run.id;
      },
    );
    if (result && result !== true)
      this.deps.log.warn('A workflow schedule will retry.', result);
  }
}
