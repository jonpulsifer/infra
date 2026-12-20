import {
  type AssistantMessage,
  type AssistantMessageEventStream,
  createAssistantMessageEventStream,
  createProvider,
  type Model,
  type Provider,
  type StreamOptions,
} from '@earendil-works/pi-ai';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { z } from 'zod';
import { BudgetRefusal, type Reserve } from './aperture-budget.ts';

const baseUrl = 'http://crew-aperture.tailscale.svc.cluster.local/v1';
const luna: Model<'openai-responses'> = {
  id: 'gpt-6-luna',
  name: 'GPT-6 Luna (Aperture)',
  provider: 'aperture',
  api: 'openai-responses',
  baseUrl,
  reasoning: true,
  input: ['text', 'image'],
  contextWindow: 272000,
  maxTokens: 128000,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  thinkingLevelMap: {
    off: 'none',
    minimal: null,
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    max: 'max',
  },
};

function anonymous(options?: StreamOptions, limit?: number) {
  if (limit !== undefined)
    options = {
      ...options,
      maxRetries: 0,
      maxTokens: Math.min(options?.maxTokens ?? limit, limit),
    };
  const send = options?.fetch ?? globalThis.fetch;
  const transport: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input) !== `${baseUrl}/responses` || init?.method !== 'POST')
        throw new Error('Unexpected Aperture request');
      return send(input, {
        method: 'POST',
        body: init.body,
        signal: init.signal,
        redirect: 'error',
        credentials: 'omit',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
      });
    },
    { preconnect: send.preconnect },
  );
  return { ...options, headers: undefined, apiKey: 'unused', fetch: transport };
}

const price = z
  .string()
  .max(48)
  .regex(/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/)
  .transform((value) => Number(value) * 1_000_000)
  .pipe(z.number().nonnegative());
const rates = z.object({
  input: price,
  output: price,
  input_cache_read: price,
  input_cache_write: price,
});
const pricing = rates.extend({
  tiers: z
    .array(rates.extend({ above_input_tokens: z.int().nonnegative() }))
    .optional(),
});
const listing = z.object({
  id: z
    .string()
    .max(96)
    .regex(/^gpt-\d+(?:\.\d+)*-(?:luna|terra|sol)$/),
  supported_endpoints: z
    .array(z.string())
    .refine((values) => values.includes('/v1/responses')),
  context_window_tokens: z.int().positive().optional(),
  max_output_tokens: z.int().positive().optional(),
  pricing: z.unknown().optional(),
});

function costRates(value: z.output<typeof rates>) {
  return {
    input: value.input,
    output: value.output,
    cacheRead: value.input_cache_read,
    cacheWrite: value.input_cache_write,
  };
}

function cost(value: unknown) {
  const parsed = pricing.safeParse(value);
  if (!parsed.success) return luna.cost;
  const tiers = parsed.data.tiers
    ?.map((row) => ({
      ...costRates(row),
      inputTokensAbove: row.above_input_tokens,
    }))
    .sort((a, b) => a.inputTokensAbove - b.inputTokensAbove);
  return { ...costRates(parsed.data), ...(tiers?.length ? { tiers } : {}) };
}

async function discover(send: typeof fetch, signal: AbortSignal) {
  const response = await send(`${baseUrl}/models`, {
    method: 'GET',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
  });
  if (!response.ok) throw new Error('Aperture catalog unavailable');
  const { data } = z
    .object({ data: z.array(z.unknown()).max(4096) })
    .parse(await response.json());
  const models = new Map<string, typeof luna>();
  for (const item of data) {
    const parsed = listing.safeParse(item);
    if (!parsed.success) continue;
    const row = parsed.data;
    if (models.has(row.id)) continue;
    const [, version, alias = ''] = row.id.split('-');
    const contextWindow = Math.min(
      luna.contextWindow,
      row.context_window_tokens ?? luna.contextWindow,
    );
    models.set(row.id, {
      ...luna,
      id: row.id,
      name: `GPT-${version} ${alias.slice(0, 1).toUpperCase()}${alias.slice(1)} (Aperture)`,
      contextWindow,
      maxTokens: Math.min(
        contextWindow,
        luna.maxTokens,
        row.max_output_tokens ?? luna.maxTokens,
      ),
      cost: cost(row.pricing),
    });
  }
  if (!models.size) throw new Error('No supported Aperture models');
  if (!models.has(luna.id)) models.set(luna.id, { ...luna });
  return models;
}

export function apertureProvider(
  send: typeof fetch = globalThis.fetch,
  reserve?: Reserve,
): Provider<'openai-responses'> {
  let catalog = new Map([[luna.id, { ...luna }]]);
  function selected(id: string) {
    const model = catalog.get(id);
    if (!model) throw new Error('Unknown Aperture model');
    return model;
  }
  const responses = openAIResponsesApi();
  function guarded(
    id: string,
    start: (
      model: typeof luna,
      limited: boolean,
    ) => AssistantMessageEventStream,
  ) {
    const model = { ...selected(id) };
    if (!reserve) return start(model, false);
    const out = createAssistantMessageEventStream();
    void (async () => {
      const settle = await reserve(model);
      const stream = start(model, !!settle);
      for await (const event of stream) {
        if (event.type === 'done' || event.type === 'error') {
          const result = event.type === 'done' ? event.message : event.error;
          if (settle) await settle(result.usage);
          out.push(event);
          out.end(result);
          return;
        }
        out.push(event);
      }
      throw new Error('Missing terminal event');
    })().catch((cause) => {
      const error: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: 'error',
        errorMessage:
          cause instanceof BudgetRefusal
            ? cause.message
            : 'Aperture request or budget accounting unavailable.',
        timestamp: Date.now(),
      };
      out.push({ type: 'error', reason: 'error', error });
      out.end(error);
    });
    return out;
  }
  const provider = createProvider<'openai-responses'>({
    id: luna.provider,
    name: 'Aperture',
    baseUrl,
    models: [luna],
    auth: {
      apiKey: {
        name: 'Anonymous',
        resolve: async () => ({
          auth: { apiKey: 'unused' },
          source: 'anonymous',
        }),
      },
    },
    api: {
      stream: (model, context, options) =>
        guarded(model.id, (selected, limited) =>
          responses.stream(
            selected,
            context,
            anonymous(options, limited ? selected.maxTokens : undefined),
          ),
        ),
      streamSimple: (model, context, options) =>
        guarded(model.id, (selected, limited) =>
          responses.streamSimple(
            selected,
            context,
            anonymous(options, limited ? selected.maxTokens : undefined),
          ),
        ),
    },
  });
  return {
    ...provider,
    getModels: () => [...catalog.values()],
    getAllModels: () => [...catalog.values()],
    refreshModelsAuth: 'configured',
    async refreshModels({ allowNetwork, signal, publish }) {
      if (!allowNetwork) return;
      const next = await discover(send, signal);
      await publish({
        update: () => {
          for (const [id, model] of next) {
            const previous = catalog.get(id);
            if (previous) next.set(id, Object.assign(previous, model));
          }
          catalog = next;
        },
      });
    },
  };
}
