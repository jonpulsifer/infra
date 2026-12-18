import { calculateCost } from '@earendil-works/pi-ai';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { CHATGPT_PROVIDER } from './route.ts';
import type { TurnTokens } from './turn-meter.ts';

const apiModels = new Map(
  openaiProvider()
    .getModels()
    .map((m) => [m.id, m] as const),
);

export function subscriptionEstimate(
  name: string,
  tokens: TurnTokens,
  messages: number | null = 1,
): number | null | undefined {
  if (!name.startsWith(`${CHATGPT_PROVIDER}/`)) return undefined;
  const model = apiModels.get(name.slice(CHATGPT_PROVIDER.length + 1));
  if (
    !model ||
    messages === null ||
    !Number.isSafeInteger(messages) ||
    messages < 1
  )
    return null;
  const { input, cacheRead, cacheWrite, output } = tokens;
  if (
    ![input, cacheRead, cacheWrite, output].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    )
  )
    return null;
  const context = input + cacheRead + cacheWrite;
  const totalTokens = context + output;
  if (!Number.isSafeInteger(totalTokens) || !totalTokens) return null;
  if (
    messages > 1 &&
    model.cost.tiers?.some((t) => context > t.inputTokensAbove)
  )
    return null;
  const cost = calculateCost(model, {
    input,
    cacheRead,
    cacheWrite,
    output,
    totalTokens,
    cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
  });
  if (
    (['input', 'cacheRead', 'cacheWrite', 'output'] as const).some(
      (key) => tokens[key] > 0 && !(cost[key] > 0),
    )
  )
    return null;
  return Number.isFinite(cost.total) ? cost.total : null;
}
