import type { SQL } from 'bun';
import { bytesOf, type SandboxShape, shapeKey } from './sandbox-shape.ts';
import type { SubagentRecord } from './subagents.ts';
import type { ToolSample } from './tool-usage.ts';
import type { TurnMeterStore, TurnRecord, TurnTokens } from './turn-meter.ts';

type ModelUsage = TurnTokens & { model: string; messages: number | null };
type ToolUsage = ToolSample & { name: string; calls: number; errors: number };
export interface TurnActivity {
  models: ModelUsage[];
  tools: ToolUsage[];
}

export class ActivityCounter {
  private readonly models = new Map<string, ModelUsage>();
  private readonly tools = new Map<string, ToolUsage>();

  message(model: string, tokens: TurnTokens) {
    const previous = this.models.get(model);
    this.models.set(model, {
      model,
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

  snapshot(): TurnActivity {
    return {
      models: [...this.models.values()],
      tools: [...this.tools.values()],
    };
  }
}

const HOUR = 3600000;
const bucket = (at: number) => Math.floor(at / HOUR) * HOUR;

export function projectTurns(records: TurnRecord[], shape: SandboxShape) {
  const key = `${shape.runtime}/${shapeKey(shape)}`;
  return records.map((r) => {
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
      models: r.activity?.models ?? [
        { model: r.model ?? 'unknown', messages: null, ...r.tokens },
      ],
      tools: r.activity?.tools ?? null,
    };
  });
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
};
export type AnalyticsReport = {
  from: number;
  to: number;
  turns: ReturnType<typeof projectTurns>;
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
    >,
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
  ): Promise<AnalyticsReport> {
    const from = bucket(now) - (days * 24 - 1) * HOUR;
    const [turns, children] = await Promise.all([
      this.store.since(from),
      this.sql<
        { created_at: string | number; usage: ChildUsage }[]
      >`SELECT created_at,usage FROM mate_child_meters WHERE created_at >= ${from} AND created_at <= ${now} ORDER BY created_at`,
    ]);
    return {
      from,
      to: now,
      turns: projectTurns(
        turns.filter((r) => r.startedAt <= now),
        shape,
      ),
      children: children.map((r) => ({
        hour: bucket(Number(r.created_at)),
        ...r.usage,
      })),
    };
  }
}
