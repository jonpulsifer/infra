import { expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AnalyticsDashboard,
  AnalyticsScreen,
} from '../../src/web/views/mate/analytics.tsx';
import {
  AgentOperations,
  ModelOperations,
  WorkerSpend,
} from '../../src/web/views/mate/analytics-operations.tsx';
import {
  WorkflowAnalytics,
  WorkflowReportView,
} from '../../src/web/views/mate/analytics-workflows.tsx';
import {
  analyticsCSV,
  HOUR,
  intervals,
  type MeterTurn,
  measure,
  provider,
  publicationSplit,
  resources,
  subscriptionDays,
  summary,
} from '../../src/web/views/mate/lib/analytics.ts';
import { type FakeNode, installDomShim } from '../harness/dom.ts';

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

test('optional telemetry preserves measured zero and explicitly counts partial coverage', () => {
  const rows = [
    { ...turn, costUsd: 0, retries: 0 },
    turn,
    { ...turn, costUsd: null, retries: 2 },
  ];
  expect(measure(rows, (r) => r.costUsd)).toMatchObject({
    value: 0,
    total: 3,
    readings: [{ value: 0 }],
  });
  expect(measure(rows, (r) => r.retries).value).toBe(2);
  expect(measure([turn], (r) => r.retries).value).toBeNull();
});

test('publication comparison honors exact classifications within the same hour, and hides an out-of-window revision', () => {
  const before: MeterTurn = {
    ...turn,
    publication: { revision: 2, hour: HOUR, side: 'before' },
  };
  const after: MeterTurn = {
    ...turn,
    publication: { revision: 2, hour: HOUR, side: 'after' },
  };
  const rows = [before, after, turn];
  expect(publicationSplit(rows, rows, { from: HOUR, to: 2 * HOUR })).toEqual({
    revision: 2,
    hour: HOUR,
    before: [before],
    after: [after],
  });
  expect(
    publicationSplit(rows, [after], { from: 2 * HOUR, to: 3 * HOUR }),
  ).toBeNull();
  expect(
    publicationSplit([turn], [turn], { from: HOUR, to: 2 * HOUR }),
  ).toBeNull();
});

test('CSV never includes thread identifiers or publication metadata', () => {
  const csv = analyticsCSV(
    [
      {
        ...turn,
        threadId: 'thread-secret',
        publication: { revision: 31, hour: HOUR, side: 'after' },
      },
    ],
    [],
  );
  for (const value of ['threadId', 'thread-secret', 'publication', 'revision'])
    expect(csv).not.toContain(value);
});

test('agent breakdown handles legacy and inactive windows', () => {
  const range = { from: HOUR, to: 2 * HOUR };
  const legacy = renderToStaticMarkup(
    <AgentOperations
      turns={[{ ...turn, tools: null }]}
      reportTurns={[turn]}
      childRecords={[]}
      range={range}
    />,
  );
  expect(legacy).toContain('0 of 1 turns measured');
  expect(legacy).toContain('No latest publication marked');
  expect(legacy).not.toContain('href="/mate/');
  expect(
    renderToStaticMarkup(
      <AgentOperations
        turns={[]}
        reportTurns={[turn]}
        childRecords={[]}
        range={range}
      />,
    ),
  ).toContain('No agent activity');
});

test('model breakdown filters model rows and never assigns turn cost or latency to a model', () => {
  const html = renderToStaticMarkup(
    <ModelOperations
      turns={[
        {
          ...turn,
          costUsd: 80,
          models: [
            { ...turn.models[0]!, costUsd: 0 },
            { ...turn.models[0]!, model: 'two/model', costUsd: 50 },
          ],
        },
      ]}
      include={(model) => model.model === 'one/model'}
    />,
  );
  expect(html).toContain('$0.00');
  expect(html).not.toContain('two/model');
  expect(html).not.toContain('$80.00');
  expect(html).not.toContain('Turn duration p90');
});

test('worker spend separates named peers and roles, preserving zero and flagging estimates and missing costs', () => {
  const child = {
    hour: HOUR,
    profile: 'operator',
    model: 'child/a',
    mode: 'background',
    role: 'reviewer',
    turns: 1,
    totalTokens: null,
    toolCount: 0,
    status: 'idle',
    isolation: 'shared',
  };
  const children = [
    { ...child, agent: 'named-peer', costUsd: 0 },
    { ...child, role: 'implementer', costUsd: 0.12, costEstimated: true },
    child,
    { ...child, costUsd: null, costEstimated: true },
  ];
  const html = renderToStaticMarkup(<WorkerSpend records={children} />);
  for (const label of [
    '$0.12 (partial, includes estimates)',
    '2 of 4 children priced · 1 estimated',
    'named-peer',
    'No named peer',
    '$0.00',
    'reviewer',
    'implementer',
  ])
    expect(html).toContain(label);
  expect(renderToStaticMarkup(<WorkerSpend records={[child]} />)).toContain(
    'Unavailable',
  );
  expect(renderToStaticMarkup(<WorkerSpend records={[]} />)).toContain(
    'No matching children',
  );
  expect(analyticsCSV([], children)).not.toContain('named-peer');
});

test('model latency counts only complete single-model attribution; overview and export keep costs separate', () => {
  const rows = [
    { ...turn, costUsd: 0.1234, retries: 1, firstTokenMs: 700 },
    {
      ...turn,
      durationMs: 88000,
      models: [{ ...turn.models[0]!, messages: null }],
    },
    {
      ...turn,
      durationMs: 99000,
      models: [...turn.models, { ...turn.models[0]!, model: 'two/model' }],
    },
  ];
  const html = renderToStaticMarkup(
    <ModelOperations turns={rows} include={(m) => m.model === 'one/model'} />,
  );
  expect(html).toContain('2.05 s');
  expect(html).toContain('0.7 s');
  expect(html).not.toContain('99 s');
  expect(html).not.toContain('88 s');
  const overview = renderToStaticMarkup(
    <AnalyticsDashboard
      report={{ turns: rows, from: HOUR, to: 2 * HOUR, children: [] }}
    />,
  );
  for (const value of [
    'Coordinator cost',
    '$0.1234',
    '1 of 3 turns priced',
    'Model retries',
  ])
    expect(overview).toContain(value);
  const csv = analyticsCSV(rows, []);
  for (const field of ['coordinatorCostUsd', 'modelRetries', 'modelCostUsd'])
    expect(csv).toContain(field);
});

test('drilling into tool errors links only readable chats and drops links when the report changes', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  function nodes(n: FakeNode): FakeNode[] {
    return [n, ...n.childNodes.flatMap(nodes)];
  }
  const draw = (rows: MeterTurn[]) =>
    act(async () => {
      root.render(
        <AgentOperations
          turns={rows}
          reportTurns={rows}
          range={{ from: HOUR, to: 2 * HOUR }}
          childRecords={[]}
        />,
      );
    });
  try {
    await draw([{ ...turn, threadId: 'allowed' }, turn]);
    const button = nodes(host).find(
      (n) => n.getAttribute?.('aria-label') === 'Inspect turns: Tool errors',
    )!;
    const key = Object.keys(button).find((name) =>
      name.startsWith('__reactProps$'),
    )!;
    await act(async () => {
      Reflect.get(button, key).onClick();
    });
    expect(
      nodes(host)
        .filter((n) => n.tagName === 'A')
        .map((n) => n.getAttribute('href')),
    ).toEqual(['/mate/allowed']);
    expect(host.textContent).toContain('Tool errors: read');
    await draw([turn]);
    expect(nodes(host).some((n) => n.tagName === 'A')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('subscription estimates count marked model-turn records only and export separately', () => {
  const model = turn.models[0]!;
  const entry = {
    ...turn,
    costUsd: 90,
    models: [
      { ...model, costUsd: 81, apiEquivalentUsd: 1.25 },
      { ...model, apiEquivalentUsd: null },
      { ...model, model: 'two/zero', apiEquivalentUsd: 0 },
      { ...model, model: 'metered/only', costUsd: 3 },
    ],
  };
  const html = renderToStaticMarkup(
    <AnalyticsDashboard
      report={{ from: 0, to: 2 * HOUR, turns: [entry], children: [] }}
    />,
  );
  for (const text of [
    '$1.25 (partial coverage)',
    '3 model-turn records priced',
    '1 subscription price',
    'installed API catalog',
    '$0.00',
    '$90.00',
  ])
    expect(html).toContain(text);
  expect(html).not.toContain('$91.25');
  const table = html.slice(html.indexOf('API-equivalent cost by model'));
  expect(table).toContain('two/zero');
  expect(table).not.toContain('metered/only');
  const [header, turnRow, pricedRow, unknownRow, zeroRow, absentRow, toolRow] =
    analyticsCSV([entry], []).split('\r\n');
  const column = header!.split(',').indexOf('apiEquivalentUsd');
  expect(
    [turnRow, pricedRow, unknownRow, zeroRow, absentRow, toolRow].map(
      (row) => row!.split(',')[column],
    ),
  ).toEqual(['""', '"1.25"', '"unknown"', '"0"', '""', '""']);
});

test('UTC day drilldown keeps the filtered subscription selection in Models', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const model = { ...turn.models[0]!, apiEquivalentUsd: 2 };
  function nodes(n: FakeNode): FakeNode[] {
    return [n, ...n.childNodes.flatMap(nodes)];
  }
  async function interact(node: FakeNode, handler: string, arg?: unknown) {
    const key = Object.keys(node).find((name) =>
      name.startsWith('__reactProps$'),
    )!;
    await act(async () => Reflect.get(node, key)[handler](arg));
  }
  try {
    await act(async () =>
      root.render(
        <AnalyticsDashboard
          report={{
            from: 22 * HOUR,
            to: 26 * HOUR,
            children: [],
            turns: [
              { ...turn, hour: 23 * HOUR, models: [model] },
              {
                ...turn,
                hour: 26 * HOUR,
                models: [{ ...model, apiEquivalentUsd: null }],
              },
              {
                ...turn,
                hour: 25 * HOUR,
                profile: 'other',
                models: [
                  { ...model, model: 'other/model', apiEquivalentUsd: 8 },
                ],
              },
            ],
          }}
        />,
      ),
    );
    const control = (label: string) =>
      nodes(host).find((n) => n.getAttribute?.('aria-label') === label)!;
    const day = (date: string) =>
      nodes(host).find((n) =>
        n.getAttribute?.('aria-label')?.startsWith(date),
      )!;
    await interact(control('All profiles'), 'onChange', {
      target: { value: 'operator' },
    });
    await interact(control('All providers'), 'onChange', {
      target: { value: 'one' },
    });
    expect(day('1970-01-01').getAttribute('aria-label')).toContain('$2.00');
    expect(day('1970-01-02').getAttribute('aria-label')).toContain(
      'Unavailable',
    );
    await interact(day('1970-01-02'), 'onClick');
    expect(host.textContent).toContain('Jan 2, 00:00 – Jan 2, 02:00 UTC');
    expect(day('1970-01-01')).toBeUndefined();
    expect(host.textContent).toContain('0 of 1 model-turn records priced');
    await interact(
      nodes(host).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Models',
      )!,
      'onClick',
    );
    expect(host.textContent).toContain('API-equivalent cost by model');
    await interact(control('All models'), 'onChange', {
      target: { value: 'missing/model' },
    });
    expect(host.textContent).toContain(
      'No subscription estimates in this selection.',
    );
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('subscription day windows clip to the selected whole hours and exclude their end', () => {
  const marked = {
    ...turn,
    models: [{ ...turn.models[0]!, apiEquivalentUsd: 1 }],
  };
  const days = subscriptionDays(
    [21, 22, 24, 26, 27].map((hour) => ({ ...marked, hour: hour * HOUR })),
    { from: 22 * HOUR, to: 27 * HOUR },
    () => true,
  );
  expect(
    days.map(({ from, to, usd }) => [from / HOUR, to / HOUR, usd]),
  ).toEqual([
    [22, 24, 1],
    [24, 27, 2],
  ]);
});

function emptyWorkflowReport() {
  const date = '2026-12-18T00:00:00Z';
  const unknownTotal = { samples: 0, value: null };
  const unknownTiming = { samples: 0, p90Ms: null };
  return {
    from: date,
    to: date,
    limit: 500,
    truncated: false,
    overview: {
      runIds: [],
      runs: 0,
      completed: 0,
      failed: 0,
      open: 0,
      retries: 0,
      terminalCompletionRate: null,
      attempts: 0,
      duration: unknownTiming,
      tokens: unknownTotal,
      reported: unknownTotal,
      estimated: unknownTotal,
      equivalent: unknownTotal,
      reportedPerCompletion: null,
      estimatedPerCompletion: null,
      equivalentPerCompletion: null,
    },
    trends: [],
    workflows: [],
    steps: [],
    attribution: [],
    runs: [],
    approvals: {
      runIds: [],
      signals: 0,
      pending: 0,
      resolved: unknownTiming,
      oldestPendingMs: null,
      rejections: null,
    },
  };
}

test('workflow analytics renders independent coverage and cost labels even without metered turns', () => {
  const markup = renderToStaticMarkup(
    <WorkflowReportView report={emptyWorkflowReport()} inspect={() => {}} />,
  );
  expect(markup).toContain('Workflow overview');
  expect(markup).toContain('Daily trends by start');
  expect(markup).toContain('Workflow comparison');
  expect(markup).toContain('Step bottlenecks');
  expect(markup).toContain('Approvals and human waits');
  expect(markup).toContain('Agent and model attribution');
  expect(markup).toContain('Unknown (0/0)');
  expect(markup).toContain('Known estimates / completion');
  expect(markup).toContain('Known reported / completion');
  expect(markup).toContain('Executions');
  const member = renderToStaticMarkup(<AnalyticsScreen admin />);
  expect(member).not.toContain('Analytics section');
  const operator = renderToStaticMarkup(
    <AnalyticsScreen admin workflowOperator />,
  );
  expect(operator).toContain('Workflows');
});

test('workflow run drilldown uses a separate read-only trace request', async () => {
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);
  const startedAt = '2026-12-17T00:00:00Z';
  const run = {
    id: 'run-id',
    name: 'example',
    version: 2,
    status: 'human',
    startedAt,
  };
  const requests: [string, string | undefined][] = [];
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      async (...[url, init]: Parameters<typeof globalThis.fetch>) => {
        requests.push([String(url), init?.method]);
        return Response.json(
          String(url).endsWith('/runs/run-id')
            ? {
                ...run,
                events: [
                  {
                    node: 'review',
                    event: 'started',
                    at: startedAt,
                    target: null,
                    status: 'human',
                  },
                ],
                attempts: [],
                waits: [],
              }
            : {
                ...emptyWorkflowReport(),
                workflows: [
                  {
                    ...emptyWorkflowReport().overview,
                    workflow: 'example v2',
                    runIds: [run.id],
                  },
                ],
                runs: [run, { ...run, id: 'other', name: 'other' }],
              },
        );
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const nodes = (n: FakeNode): FakeNode[] => [
    n,
    ...n.childNodes.flatMap(nodes),
  ];
  try {
    await act(async () =>
      root.render(<WorkflowAnalytics days={7} refresh={0} retry={() => {}} />),
    );
    const group = nodes(host).find(
      (n) =>
        n.getAttribute?.('aria-label') === 'Show executions for example v2',
    )!;
    const groupProps = Object.keys(group).find((k) =>
      k.startsWith('__reactProps$'),
    )!;
    await act(async () => Reflect.get(group, groupProps).onClick());
    expect(host.textContent).not.toContain('other');
    const inspect = nodes(host).find(
      (n) => n.getAttribute?.('aria-label') === 'Inspect example run run-id',
    )!;
    const props = Object.keys(inspect).find((k) =>
      k.startsWith('__reactProps$'),
    )!;
    await act(async () => Reflect.get(inspect, props).onClick());
    expect(host.textContent).toContain('Ledger timeline');
    expect(host.textContent).toContain('review');
    expect(requests).toEqual([
      ['/api/mate/admin/workflows/analytics?days=7', 'GET'],
      ['/api/mate/admin/workflows/analytics/runs/run-id', 'GET'],
    ]);
  } finally {
    await act(async () => root.unmount());
    fetch.mockRestore();
    dom.restore();
  }
});

test('provider details separate bills and estimates without assigning mixed turn latency', () => {
  const model = {
    ...turn.models[0]!,
    model: 'aperture/example',
    serving: {
      fallbackMessages: 1,
      errors: 1,
      billedUsd: 0,
      estimatedUsd: 0.25,
      unknownCosts: 1,
    },
  };
  const mixed = {
    ...turn,
    models: [model, { ...model, model: 'openai-codex/example' }],
  };
  const html = renderToStaticMarkup(
    <ModelOperations
      turns={[mixed]}
      include={(m) => m.model === model.model}
    />,
  );
  expect(html).toContain('Aperture');
  expect(html).not.toContain('ChatGPT subscription');
  expect(html).toContain('Fallback messages: 1 · Errors: 1');
  expect(html).toContain(
    'Billed $0.00 · estimated $0.25 · Unpriced messages: 1',
  );
  expect(html).toContain('p90 over 0 turns');
  expect(analyticsCSV([mixed], [])).toContain('billedUsd');
});
