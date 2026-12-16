import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AnalyticsDashboard,
  AnalyticsScreen,
} from '../../src/web/views/mate/analytics.tsx';
import {
  analyticsCSV,
  HOUR,
  intervals,
  type MeterTurn,
  provider,
  resources,
  summary,
} from '../../src/web/views/mate/lib/analytics.ts';

const turn: MeterTurn = {
  hour: HOUR,
  profile: 'operator',
  source: 'reused',
  reason: 'end_turn',
  durationMs: 2050,
  firstTokenMs: null,
  models: [
    {
      model: 'one/model',
      input: 1,
      cacheRead: 8,
      cacheWrite: 1,
      output: 10,
      messages: 1,
    },
  ],
  tools: [
    { name: 'read', calls: 2, errors: 1, category: 'read', textChars: 100 },
  ],
  usage: {
    memoryBytes: 2 ** 30,
    memoryPeakBytes: 4 * 2 ** 30,
    memoryLimitBytes: 4 * 2 ** 30,
    limitFromShape: false,
    cpuSeconds: 0,
    ioReadBytes: 100,
    ioWriteBytes: null,
    netRxBytes: 0,
    netTxBytes: 0,
  },
};

test('ranks per-worker turn-end pressure separately from lifetime highs and preserves real zeroes', () => {
  const v = resources([
    turn,
    {
      ...turn,
      usage: {
        ...turn.usage!,
        memoryBytes: 900,
        memoryLimitBytes: 1000,
        limitFromShape: true,
        cpuSeconds: null,
      },
    },
    {
      ...turn,
      usage: {
        ...turn.usage!,
        memoryBytes: 0,
        memoryLimitBytes: null,
        cpuSeconds: null,
      },
    },
    { ...turn, usage: null },
  ]);
  expect(v.memory).toEqual({
    samples: 3,
    p50: 900,
    p90: 2 ** 30,
    max: 2 ** 30,
  });
  expect(v.load).toEqual({ samples: 2, p50: 0.25, p90: 0.9, max: 0.9 });
  expect(v.high).toBe(1);
  expect(v.inferred).toBe(1);
  expect(v.peak.p90).toBe(4 * 2 ** 30);
  expect(v.cpu).toBe(0);
  expect(v.cpuSamples).toBe(1);
  expect(v.write).toBeNull();
  expect(v.rx).toBe(0);
  expect(resources([{ ...turn, usage: null }]).cpu).toBeNull();
});

test('histories use exclusive upper bounds and do not fill missing usage with zeroes', () => {
  const p = intervals(
    [
      turn,
      { ...turn, hour: 2 * HOUR, tools: null },
      { ...turn, hour: 3 * HOUR },
    ],
    { from: 0, to: 3 * HOUR },
  );
  expect(p.map((r) => [r.turns.length, r.covered, r.memory.p90])).toEqual([
    [0, 0, null],
    [1, 1, 2 ** 30],
    [1, 0, 2 ** 30],
  ]);
  const combined = summary(p.flatMap((r) => r.turns));
  expect(combined).toMatchObject({
    calls: 2,
    errors: 1,
    covered: 1,
    chars: 100,
    total: 40,
    cacheHit: 0.8,
    messages: 2,
  });
  expect(provider('a/b/c')).toBe('a');
  expect(provider('unknown')).toBe('unknown');
  expect(intervals([turn], { from: 0, to: 5 * HOUR }, 2).at(-1)?.to).toBe(
    5 * HOUR,
  );
});

test('CSV keeps tool, model, turn and child measures separate and escapes spreadsheet formulas', () => {
  const csv = analyticsCSV(
    [{ ...turn, profile: '=danger,"x"' }],
    [
      {
        hour: 0,
        profile: 'operator',
        model: 'child/a',
        mode: 'background',
        role: 'reviewer',
        turns: 1,
        totalTokens: null,
        toolCount: 3,
        status: 'idle',
        isolation: 'shared',
      },
    ],
  );
  expect(csv.split('\r\n')).toHaveLength(5);
  expect(csv).toContain(`"'=danger,""x"""`);
  for (const kind of ['turn', 'model', 'tool', 'subagent'])
    expect(csv).toContain(`"${kind}"`);
  expect(csv).toContain('memoryLimitBytes');
  expect(csv).toContain('1970-01-01T01:00:00.000Z');
});

test('the overview shows CPU and memory together and no invented calls on historical records', () => {
  const html = renderToStaticMarkup(
    <AnalyticsDashboard
      report={{
        from: 0,
        to: HOUR + 10,
        children: [],
        turns: [{ ...turn, tools: null }],
      }}
    />,
  );
  for (const label of [
    'Memory · p90',
    '1.00 GiB',
    '25.0% of limit',
    'Sandbox CPU',
    'No detailed tool records yet.',
    'Subagents',
    'Sandboxes',
    'Export CSV',
  ])
    expect(html).toContain(label);
  expect(html).not.toContain('4.00 GiB');
  expect(renderToStaticMarkup(<AnalyticsScreen admin={false} />)).toContain(
    'Crew admin access required',
  );
});
