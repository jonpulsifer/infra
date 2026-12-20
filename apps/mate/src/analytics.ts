import type { SQL } from 'bun';
import { bytesOf, type SandboxShape, shapeKey } from './sandbox-shape.ts';
import { publicationMarkers } from './settings.ts';
import type { SubagentRecord } from './subagents.ts';
import { subscriptionEstimate } from './subscription-cost.ts';
import type { ToolSample } from './tool-usage.ts';
import type {
  ServingMeter,
  TurnMeterStore,
  TurnRecord,
  TurnTokens,
} from './turn-meter.ts';

type ModelUsage = TurnTokens & {
  model: string;
  messages: number | null;
  costUsd?: number | null;
  apiEquivalentUsd?: number | null;
  serving?: ServingMeter;
};
type ToolUsage = ToolSample & { name: string; calls: number; errors: number };
export interface TurnActivity {
  models: ModelUsage[];
  tools: ToolUsage[];
  retries?: number;
}

export function knownCost(cost: unknown): cost is number {
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0;
}

export class ActivityCounter {
  private readonly models = new Map<
    string,
    ModelUsage & { costUsd: number | null }
  >();
  private readonly tools = new Map<string, ToolUsage>();

  private retries = 0;

  retry() {
    this.retries++;
  }

  message(
    model: string,
    tokens: TurnTokens,
    costUsd: number | null,
    observation?: { fallback: boolean; error: boolean; billed: boolean },
  ) {
    const previous = this.models.get(model);
    const estimate = subscriptionEstimate(model, tokens);
    const equivalent =
      estimate === undefined
        ? undefined
        : estimate === null || previous?.apiEquivalentUsd === null
          ? null
          : (previous?.apiEquivalentUsd ?? 0) + estimate;
    const total = (previous?.costUsd ?? 0) + (costUsd ?? 0);
    const prior = previous?.serving;
    const serving =
      observation && (!previous || prior)
        ? {
            fallbackMessages:
              (prior?.fallbackMessages ?? 0) + Number(observation.fallback),
            errors: (prior?.errors ?? 0) + Number(observation.error),
            billedUsd:
              observation.billed && knownCost(costUsd)
                ? (prior?.billedUsd ?? 0) + costUsd
                : (prior?.billedUsd ?? null),
            estimatedUsd:
              !observation.billed &&
              estimate === undefined &&
              knownCost(costUsd)
                ? (prior?.estimatedUsd ?? 0) + costUsd
                : (prior?.estimatedUsd ?? null),
            unknownCosts:
              (prior?.unknownCosts ?? 0) + Number(!knownCost(costUsd)),
          }
        : undefined;
    this.models.set(model, {
      ...(serving ? { serving } : {}),
      ...(equivalent !== undefined ? { apiEquivalentUsd: equivalent } : {}),
      model,
      costUsd:
        previous?.costUsd !== null && knownCost(costUsd) && knownCost(total)
          ? total
          : null,
      messages: (previous?.messages ?? 0) + 1,
      input: (previous?.input ?? 0) + tokens.input,
      output: (previous?.output ?? 0) + tokens.output,
      cacheRead: (previous?.cacheRead ?? 0) + tokens.cacheRead,
      cacheWrite: (previous?.cacheWrite ?? 0) + tokens.cacheWrite,
    });
  }

  tool(name: string, failed: boolean, sample: ToolSample) {
    const key = JSON.stringify([name, sample.category, sample.candidate]);
    const previous = this.tools.get(key);
    this.tools.set(key, {
      name,
      category: sample.category,
      candidate: sample.candidate,
      calls: (previous?.calls ?? 0) + 1,
      errors: (previous?.errors ?? 0) + Number(failed),
      textChars: (previous?.textChars ?? 0) + sample.textChars,
    });
  }

  snapshot() {
    return {
      models: [...this.models.values()],
      tools: [...this.tools.values()],
      retries: this.retries,
    };
  }
}

const HOUR = 3600000;
const bucket = (at: number) => Math.floor(at / HOUR) * HOUR;

export function projectTurns(records: TurnRecord[], shape: SandboxShape) {
  const key = `${shape.runtime}/${shapeKey(shape)}`;
  return records.map((r) => {
    const usageModels: ModelUsage[] = r.activity?.models ?? [
      { model: r.model ?? 'unknown', messages: null, ...r.tokens },
    ];
    const legacyCost =
      usageModels.every((m) => m.costUsd === undefined) &&
      knownCost(r.costUsd) &&
      r.costUsd > 0
        ? r.costUsd
        : null;
    const models = usageModels.map((m) => ({
      ...m,
      ...(m.apiEquivalentUsd === undefined
        ? {
            apiEquivalentUsd: subscriptionEstimate(
              m.model,
              m,
              m.messages ?? null,
            ),
          }
        : {}),
      costUsd: knownCost(m.costUsd)
        ? m.costUsd
        : r.activity &&
            usageModels.length === 1 &&
            m.model !== 'unknown' &&
            (r.model == null || r.model === m.model)
          ? legacyCost
          : null,
    }));
    const total = models.reduce((sum, m) => sum + (m.costUsd ?? 0), 0);
    const retries = r.activity?.retries;
    const u = r.meter?.usage;
    const limitFromShape =
      u?.memoryLimitBytes === undefined && r.meter?.shape === key;
    return {
      hour: bucket(r.startedAt),
      profile: r.profile,
      reason: r.stopReason,
      durationMs: r.durationMs,
      firstTokenMs: r.firstTokenMs,
      source: r.source ?? 'none',
      usage: u
        ? {
            cpuSeconds: u.cpuSeconds,
            memoryBytes: u.memoryBytes,
            memoryPeakBytes: u.memoryPeakBytes,
            limitFromShape,
            memoryLimitBytes: limitFromShape
              ? bytesOf(shape.memoryLimit)
              : (u.memoryLimitBytes ?? null),
            ioReadBytes: u.ioReadBytes,
            ioWriteBytes: u.ioWriteBytes,
            netRxBytes: u.netRxBytes,
            netTxBytes: u.netTxBytes,
          }
        : null,
      costUsd:
        models.length > 0 &&
        models.every((m) => m.costUsd !== null) &&
        knownCost(total)
          ? total
          : legacyCost,
      retries: knownCost(retries) && Number.isInteger(retries) ? retries : null,
      models,
      tools: r.activity?.tools ?? null,
    };
  });
}

export interface AnalyticsViewer {
  readonly threads: ReadonlyMap<string, string>;
  readonly publications: boolean;
}

type ChildFields =
  | 'role'
  | 'mode'
  | 'model'
  | 'isolation'
  | 'status'
  | 'turns'
  | 'toolCount';
type ChildUsage = Pick<SubagentRecord, ChildFields> & {
  profile: string;
  totalTokens: number | null;
  agent?: string;
  costUsd?: number | null;
  costEstimated?: boolean;
};
export type AnalyticsReport = {
  from: number;
  to: number;
  turns: (ReturnType<typeof projectTurns>[number] & {
    threadId?: string;
    publication?: { revision: number; hour: number; side: 'before' | 'after' };
  })[];
  children: (ChildUsage & { hour: number })[];
};

export class CrewAnalytics {
  constructor(
    private readonly sql: SQL,
    private readonly store: TurnMeterStore,
  ) {}

  async saveChild(
    session: string,
    profile: string,
    child: Pick<
      SubagentRecord,
      'conversationId' | 'createdAt' | 'updatedAt' | 'totalTokens' | ChildFields
    > &
      Partial<Pick<SubagentRecord, 'costUsd' | 'costEstimated' | 'agent'>>,
  ) {
    const usage: ChildUsage = {
      profile,
      role: child.role,
      mode: child.mode,
      model: child.model,
      isolation: child.isolation,
      status: child.status,
      turns: child.turns,
      toolCount: child.toolCount,
      totalTokens: child.totalTokens ?? null,
      ...(child.agent ? { agent: child.agent } : {}),
      costUsd:
        knownCost(child.costUsd) && child.costUsd > 0 ? child.costUsd : null,
      costEstimated: child.costEstimated === true,
    };
    await this
      .sql`INSERT INTO mate_child_meters (session_id,conversation_id,created_at,updated_at,usage)
      VALUES (${session},${String(child.conversationId)},${child.createdAt},${child.updatedAt},${JSON.stringify(usage)}::text::jsonb)
      ON CONFLICT (session_id,conversation_id) DO UPDATE SET
        updated_at=EXCLUDED.updated_at, usage=EXCLUDED.usage
      WHERE mate_child_meters.updated_at < EXCLUDED.updated_at OR
       (mate_child_meters.updated_at = EXCLUDED.updated_at AND mate_child_meters.usage->>'status' = 'running' AND EXCLUDED.usage->>'status' <> 'running')`;
  }

  async report(
    days: number,
    now: number,
    shape: SandboxShape,
    viewer?: AnalyticsViewer,
  ): Promise<AnalyticsReport> {
    const from = bucket(now) - (days * 24 - 1) * HOUR;
    const [turns, children, publications] = await Promise.all([
      this.store.since(from),
      this.sql<
        { created_at: string | number; usage: ChildUsage }[]
      >`SELECT created_at,usage FROM mate_child_meters WHERE created_at >= ${from} AND created_at <= ${now} ORDER BY created_at`,
      viewer?.publications ? publicationMarkers(this.sql, from, now) : null,
    ]);
    const records = turns.filter((r) => r.startedAt <= now);
    const projected: AnalyticsReport['turns'] = projectTurns(records, shape);
    for (const [index, turn] of projected.entries()) {
      const record = records[index]!;
      const id = viewer?.threads.get(record.thread);
      if (id) turn.threadId = id;
      const marker = publications?.get(turn.profile);
      if (marker)
        turn.publication = {
          revision: marker.revision,
          hour: bucket(marker.at),
          side: record.startedAt < marker.at ? 'before' : 'after',
        };
    }
    return {
      from,
      to: now,
      turns: projected,
      children: children.map((r) => ({
        hour: bucket(Number(r.created_at)),
        ...r.usage,
      })),
    };
  }
}
