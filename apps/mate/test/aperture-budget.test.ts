import { expect, test } from 'bun:test';
import { InMemoryCredentialStore, type Usage } from '@earendil-works/pi-ai';
import { apertureProvider } from '../src/aperture.ts';
import {
  type Accounting,
  AperturePolicy,
  BudgetRefusal,
  postgresBudget,
  reservations,
} from '../src/aperture-budget.ts';
import { systemClock } from '../src/clock.ts';
import { silentLog } from '../src/log.ts';
import {
  createModelSetup,
  defaultProviders,
  refreshAperture,
} from '../src/model.ts';
import { withDatabase } from './db.ts';

function usage(total: number, totalFromProvider = false): Usage {
  return {
    input: 10,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 20,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total,
      totalFromProvider,
    },
  };
}
test('UTC holds survive a new gate and prevent concurrent admission; billed and estimated amounts stay separate', async () => {
  let now = 0;
  const clock = { ...systemClock, now: () => now };
  const alerts: string[] = [];
  const log = {
    ...silentLog,
    warn: (msg: string) => {
      alerts.push(msg);
    },
  };
  const state = {
    held: 0,
    billed: 0,
    estimated: 0,
    alerted: false,
    exhausted: false,
  };
  const second = { ...state };
  const update: Accounting = async (day, change) =>
    change(day === '1970-01-01' ? state : second, {
      dailyUsd: 1,
      alertPercent: 50,
    });
  const reserve = reservations(update, clock, log);
  const [base] = apertureProvider().getModels();
  if (!base) throw new Error('missing model');
  await expect(reserve(base)).rejects.toThrow('priced');
  const model = {
    ...base,
    contextWindow: 250000,
    maxTokens: 250000,
    cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  };
  const [a, b] = await Promise.all([reserve(model), reserve(model)]);
  expect(state.held).toBe(1000000);
  await expect(reservations(update, clock, log)(model)).rejects.toThrow(
    'reserved',
  );
  await a?.(usage(0.5));
  now = 86400000;
  await b?.(usage(0.5, true));
  expect(state).toMatchObject({ estimated: 500000, billed: 500000, held: 0 });
  expect(alerts).toEqual([
    'Aperture daily budget threshold reached',
    'Aperture daily budget exhausted',
  ]);
  const next = await reserve(model);
  await next?.(usage(0));
  expect(second.held).toBe(500000);
});
test('disabled policy passes unpriced model and invalid limits fail validation', async () => {
  const [base] = apertureProvider().getModels();
  if (!base) throw new Error('missing model');
  const reserve = reservations(
    async (_, change) =>
      change(
        { held: 0, billed: 0, estimated: 0, alerted: false, exhausted: false },
        null,
      ),
    systemClock,
    silentLog,
  );
  expect(await reserve(base)).toBeNull();
  expect(
    AperturePolicy.safeParse({ dailyUsd: -1, alertPercent: 101 }).success,
  ).toBeFalse();
});
test('direct and fallback streams propagate the refusal without sending', async () => {
  const provider = apertureProvider(fetch, async () => {
    throw new BudgetRefusal('Aperture daily USD budget exhausted');
  });
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6.2-sol',
    thinking: 'medium',
    fallbackSpec: 'aperture/gpt-6-luna',
    credentials: new InMemoryCredentialStore(),
    log: silentLog,
    providers: defaultProviders().map((p) =>
      p.id === 'aperture' ? provider : p,
    ),
  });
  let calls = 0;
  const transport = Object.assign(
    async () => {
      calls++;
      throw new Error('unexpected');
    },
    { preconnect: fetch.preconnect },
  );
  const direct = setup.direct.getModel('aperture', 'gpt-6-luna');
  if (!direct) throw new Error('missing direct');
  for (const model of [direct, setup.model]) {
    const result = await setup.models
      .streamSimple(
        model,
        { messages: [{ role: 'user', content: 'hello', timestamp: 1 }] },
        { fetch: transport },
      )
      .result();
    expect(result.errorMessage).toContain(
      'Aperture daily USD budget exhausted',
    );
  }
  expect(calls).toBe(0);
});
test('priced streams settle catalog estimates before returning results', async () => {
  const state = {
    held: 0,
    billed: 0,
    estimated: 0,
    alerted: false,
    exhausted: false,
  };
  const reserve = reservations(
    async (_, change) => change(state, { dailyUsd: 2, alertPercent: 50 }),
    systemClock,
    silentLog,
  );
  const catalog = Object.assign(
    async () =>
      Response.json({
        data: [
          {
            id: 'gpt-6-luna',
            supported_endpoints: ['/v1/responses'],
            pricing: {
              input: '0.000001',
              output: '0.000002',
              input_cache_read: '0',
              input_cache_write: '0',
            },
          },
        ],
      }),
    { preconnect: fetch.preconnect },
  );
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6.2-sol',
    thinking: 'medium',
    fallbackSpec: 'aperture/gpt-6-luna',
    credentials: new InMemoryCredentialStore(),
    log: silentLog,
    providers: defaultProviders().map((p) =>
      p.id === 'aperture' ? apertureProvider(catalog, reserve) : p,
    ),
  });
  expect(await refreshAperture(setup, new AbortController().signal)).toBeTrue();
  const transport = Object.assign(
    async () =>
      new Response(
        'data: {"type":"response.completed","response":{"status":"completed","output":[],"usage":{"input_tokens":100,"output_tokens":50,"total_tokens":150}}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      ),
    { preconnect: fetch.preconnect },
  );
  const result = await setup.models
    .streamSimple(
      setup.model,
      { messages: [{ role: 'user', content: 'hello', timestamp: 1 }] },
      { fetch: transport },
    )
    .result();
  expect(result.stopReason).toBe('stop');
  expect(state).toMatchObject({ held: 0, billed: 0, estimated: 200 });
});

const database = withDatabase();
test('Postgres serializes competing reservations across gates and retains settlement', async () => {
  const { sql } = database();
  const gate = () =>
    postgresBudget(sql, { ...systemClock, now: () => 0 }, silentLog);
  const [base] = apertureProvider().getModels();
  if (!base) throw new Error('missing model');
  const model = {
    ...base,
    contextWindow: 250000,
    maxTokens: 250000,
    cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
  };
  expect(await gate().reserve(model)).toBeNull();
  await sql`INSERT INTO mate_settings (key,value,updated_at) VALUES ('apertureBudget',${JSON.stringify({ dailyUsd: 1, alertPercent: 80 })},0)`;
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, () => gate().reserve(model)),
  );
  const accepted = results.filter((r) => r.status === 'fulfilled');
  expect(accepted).toHaveLength(2);
  for (const r of results)
    if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(BudgetRefusal);
  expect((await gate().status()).heldUsd).toBe(1);
  await Promise.all(accepted.map((r) => r.value?.(usage(0.25, true))));
  expect(await gate().status()).toMatchObject({ heldUsd: 0, billedUsd: 0.5 });
});
