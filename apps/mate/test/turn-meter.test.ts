import { describe, expect, test } from 'bun:test';
import type { ConversationId } from '@earendil-works/pi-durable';
import {
  ActivityCounter,
  CrewAnalytics,
  projectTurns,
} from '../src/analytics.ts';
import { benchGroups, benchTable } from '../src/bench.ts';
import { DEFAULT_SHAPE, shapeKey } from '../src/sandbox-shape.ts';
import {
  MemoryTurnMeterStore,
  PostgresTurnMeterStore,
  quantiles,
  summarize,
  TurnMeter,
  type TurnRecord,
  usageBetween,
} from '../src/turn-meter.ts';
import { withDatabase } from './db.ts';
import { FakeClock, RecordingInstruments, RecordingLog } from './support.ts';

function record(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    thread: 'web:web:1',
    profile: 'operator',
    model: 'opencode-go/deepseek-v4.1-flash',
    stopReason: 'end_turn',
    startedAt: 1_000,
    durationMs: 30_000,
    firstTokenMs: 4_000,
    sandbox: 'mate-web-1',
    source: 'fresh',
    meter: {
      shape: 'runc/abc123abc123',
      mintMs: 2_500,
      mintSteps: { creating: 300, booting: 2_200 },
      usage: {
        cpuSeconds: 12,
        memoryBytes: 200 * 2 ** 20,
        memoryPeakBytes: 400 * 2 ** 20,
        ioReadBytes: 1_000,
        ioWriteBytes: 50 * 2 ** 20,
        netRxBytes: 20 * 2 ** 20,
        netTxBytes: 2 ** 20,
      },
    },
    tokens: { input: 1_000, cacheRead: 8_000, cacheWrite: 1_000, output: 300 },
    costUsd: 0.01,
    tools: 4,
    ...overrides,
  };
}

const sample = (overrides: Record<string, number | null>) => ({
  at: 0,
  cpuUsec: 1_000_000,
  memoryBytes: 100,
  memoryPeakBytes: 200,
  ioReadBytes: 10,
  ioWriteBytes: 20,
  netRxBytes: 30,
  netTxBytes: 40,
  ...overrides,
});

describe('the turn meter', () => {
  test('a turn uses what the sandbox counted between its two samples', () => {
    const usage = usageBetween(
      sample({}),
      sample({
        cpuUsec: 3_500_000,
        memoryBytes: 150,
        memoryPeakBytes: 900,
        memoryLimitBytes: 1000,
        ioWriteBytes: 520,
        netRxBytes: 1_030,
      }),
    );
    expect(usage).toEqual({
      cpuSeconds: 2.5,
      memoryBytes: 150,
      memoryPeakBytes: 900,
      memoryLimitBytes: 1000,
      ioReadBytes: 0,
      ioWriteBytes: 500,
      netRxBytes: 1_000,
      netTxBytes: 0,
    });
  });

  test('a counter that went backwards or is missing counts as unknown', () => {
    const usage = usageBetween(
      sample({ netRxBytes: 500, cpuUsec: null }),
      sample({ netRxBytes: 10, cpuUsec: 2 }),
    );
    expect(usage.netRxBytes).toBeNull();
    expect(usage.cpuSeconds).toBeNull();
  });

  test('quantiles skip unknowns and pick nearest ranks', () => {
    expect(quantiles([5, null, 1, 3, 2, 4])).toEqual({
      p50: 3,
      p90: 5,
      max: 5,
    });
    expect(quantiles([null])).toEqual({ p50: null, p90: null, max: null });
  });

  test('the summary reports the cache hit ratio over every prompt token', () => {
    const summary = summarize(
      [
        record(),
        record({
          tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 1 },
          source: 'reused',
        }),
      ],
      7,
    );
    expect(summary.turns).toBe(2);
    expect(summary.cacheHitRatio).toBe(0.8);
    expect(summary.sources).toEqual({ fresh: 1, reused: 1 });
    expect(summary.shapes).toEqual({ 'runc/abc123abc123': 2 });
    expect(summary.cpuSeconds.p50).toBe(12);
    expect(summary.netTxBytes.p50).toBe(2 ** 20);
  });

  test('records go to the instruments and the store, and a store fault only logs', async () => {
    const store = new MemoryTurnMeterStore();
    const instruments = new RecordingInstruments();
    const log = new RecordingLog();
    const clock = new FakeClock();
    const meter = new TurnMeter({ store, instruments, clock, log });
    meter.record(record({ startedAt: clock.now() }));
    await Bun.sleep(0);
    expect(instruments.metered).toHaveLength(1);
    expect((await meter.summary(1))?.turns).toBe(1);

    const broken = new TurnMeter({
      store: {
        insert: () => Promise.reject(new Error('mate-db is away')),
        since: async () => [],
      },
      instruments,
      clock,
      log,
    });
    broken.record(record());
    await Bun.sleep(0);
    expect(log.of('the turn meter could not store a turn')).toHaveLength(1);
  });

  test('the bench groups turns by shape and prints one row each', () => {
    const records = [
      record(),
      record({
        meter: {
          shape: 'kata-clh/def456def456',
          mintMs: 9_000,
          mintSteps: {},
          usage: null,
        },
      }),
    ];
    const groups = benchGroups(records, 'shape', 7);
    expect([...groups.keys()].sort()).toEqual([
      'kata-clh/def456def456',
      'runc/abc123abc123',
    ]);
    const table = benchTable(groups);
    expect(table.split('\n')).toHaveLength(3);
    expect(table).toContain('80%');
    expect(table).toContain('400Mi');
    expect(table).toContain('net tx');
    expect(table).toContain('1Mi/1Mi/1Mi');
  });
});

describe('analytics', () => {
  const db = withDatabase();

  test('keeps usage but never returns identifiers, legacy card counts or unknown limits', () => {
    const r = record();
    const meter = { ...r.meter!, shape: `runc/${shapeKey(DEFAULT_SHAPE)}` };
    const rows = projectTurns(
      [
        r,
        record({ meter }),
        record({
          meter: {
            ...meter,
            usage: { ...meter.usage!, memoryLimitBytes: null },
          },
        }),
      ],
      DEFAULT_SHAPE,
    );
    expect(rows.map((t) => t.usage?.memoryLimitBytes)).toEqual([
      null,
      4 * 2 ** 30,
      null,
    ]);
    expect(rows.map((t) => t.usage?.limitFromShape)).toEqual([
      false,
      true,
      false,
    ]);
    expect(rows[0]?.tools).toBeNull();
    expect(rows[0]?.models[0]?.input).toBe(1000);
    expect(JSON.stringify(rows)).not.toContain(r.thread);
    expect(JSON.stringify(rows)).not.toContain(r.sandbox!);
  });

  test('stores activity and counts each child once even after a stale registry update', async () => {
    const store = new PostgresTurnMeterStore(db().sql);
    const analytics = new CrewAnalytics(db().sql, store);
    const counter = new ActivityCounter();
    for (const failed of [true, false])
      counter.tool('read', failed, { category: 'read', textChars: 3 });
    const now = 100 * 3600000;
    await store.insert(
      record({ startedAt: now, activity: counter.snapshot() }),
    );
    const child = {
      conversationId: 1 as ConversationId,
      createdAt: now - 100,
      updatedAt: now - 100,
      role: 'reviewer',
      mode: 'background',
      isolation: 'shared',
      status: 'running',
      turns: 0,
      toolCount: 0,
      model: 'provider/model',
      title: 'private title',
    } as const;
    await analytics.saveChild('private session', 'operator', child);
    await analytics.saveChild('private session', 'operator', {
      ...child,
      updatedAt: now,
      status: 'idle',
      turns: 1,
      toolCount: 2,
      totalTokens: 42,
    });
    await analytics.saveChild('private session', 'operator', child);
    const report = await analytics.report(1, now, DEFAULT_SHAPE);
    expect(report.turns).toHaveLength(1);
    expect(report.turns[0]?.tools).toEqual([
      { name: 'read', category: 'read', calls: 2, errors: 1, textChars: 6 },
    ]);
    expect(report.children).toHaveLength(1);
    expect(report.children[0]).toMatchObject({
      status: 'idle',
      totalTokens: 42,
    });
    expect(JSON.stringify(report)).not.toContain('private');
    expect(
      (await analytics.report(1, now + 86400000, DEFAULT_SHAPE)).children,
    ).toHaveLength(0);
  });
});

describe('the turn meter store', () => {
  const db = withDatabase();
  test('round-trips a turn through mate-db', async () => {
    const store = new PostgresTurnMeterStore(db().sql);
    await store.insert(record());
    await store.insert(record({ startedAt: 50, meter: null }));
    const read = await store.since(500);
    expect(read).toEqual([record()]);
  });
});
