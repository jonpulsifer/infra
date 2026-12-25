import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import {
  type Api,
  clampThinkingLevel,
  createModels,
  getSupportedThinkingLevels,
  type Model,
  type Models,
  type Provider,
} from '@earendil-works/pi-ai';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import { apertureProvider } from './aperture.ts';
import type { ModelSetup, ModelSetupOptions } from './brain-inputs.ts';
import { systemClock } from './clock.ts';
import { ConfigError } from './config.ts';
import {
  CHATGPT_PROVIDER,
  routeModels,
  spec,
  unpriced,
  unroutedModels,
} from './route.ts';

export { CHATGPT_PROVIDER } from './route.ts';

export const CHATGPT_MODEL = 'gpt-6-sol';

export function defaultProviders(): Provider[] {
  const codex = openaiCodexProvider();
  const models = codex.getModels().map((model) => ({
    ...model,
    headers: {
      ...model.headers,
      originator: 'kthx_crew',
      'user-agent': 'kthx_crew/1.0',
    },
  }));
  return [
    { ...codex, getModels: () => models, getAllModels: () => models },
    apertureProvider(),
  ];
}

function lookup(models: Models, name: string, wanted: string): Model<Api> {
  const slash = wanted.indexOf('/');
  const provider = slash > 0 ? wanted.slice(0, slash) : '';
  const id = slash > 0 ? wanted.slice(slash + 1) : '';
  const registered = models.getProviders().map((one) => one.id);
  if (!registered.includes(provider) || !id) {
    throw new ConfigError(
      `${name} must be ${registered.join('/<model> or ')}/<model>, got ${wanted}`,
    );
  }
  const model = models.getModel(provider, id);
  if (!model) {
    throw new ConfigError(`${name} names ${wanted}, which pi-ai does not list`);
  }
  return model;
}

function supported(name: string, model: Model<Api>, level: ThinkingLevel) {
  const levels = getSupportedThinkingLevels(model);
  if (!levels.includes(level)) {
    throw new ConfigError(
      `${name}=${level} is not a level ${spec(model)} supports: ${levels.join(', ')}`,
    );
  }
}

export function createModelSetup({
  spec: wanted,
  thinking,
  fallbackSpec = null,
  fallbackThinking = null,
  credentials,
  providers = defaultProviders(),
  log,
  clock = systemClock,
  metrics,
}: ModelSetupOptions): ModelSetup {
  const direct = createModels({
    credentials,
    authContext: {
      env: async () => undefined,
      fileExists: () => Promise.resolve(false),
    },
  });
  for (const provider of providers) direct.setProvider(provider);
  const model = lookup(direct, 'MATE_MODEL', wanted);
  supported('MATE_THINKING', model, thinking);
  const chatgpt = model.provider === CHATGPT_PROVIDER;
  if (fallbackSpec === null && !chatgpt) {
    return {
      models: unroutedModels(direct),
      direct,
      model,
      thinking,
      router: null,
    };
  }
  let fallback: { model: Model<Api>; thinking: ThinkingLevel } | null = null;
  if (fallbackSpec !== null) {
    if (!chatgpt) {
      throw new ConfigError(
        `MATE_FALLBACK_MODEL answers when ChatGPT cannot, so MATE_MODEL must be ${CHATGPT_PROVIDER}/<model>, got ${wanted}; set MATE_FALLBACK_MODEL=none`,
      );
    }
    const backup = lookup(direct, 'MATE_FALLBACK_MODEL', fallbackSpec);
    if (backup.provider === model.provider && backup.id === model.id) {
      throw new ConfigError(
        `MATE_FALLBACK_MODEL must differ from MATE_MODEL, both ${wanted}; set it to none for no fallback`,
      );
    }
    const level = fallbackThinking ?? clampThinkingLevel(backup, thinking);
    supported('MATE_FALLBACK_THINKING', backup, level);
    if (backup.contextWindow < model.contextWindow) {
      log.warn('the fallback model has the smaller context window', {
        primary: spec(model),
        primaryWindow: model.contextWindow,
        fallback: spec(backup),
        fallbackWindow: backup.contextWindow,
      });
    }
    fallback = { model: backup, thinking: level };
  }
  const { models, router } = routeModels(direct, {
    primary: model,
    fallback,
    clock,
    log,
    metrics,
  });
  return { models, direct, model: unpriced(model), thinking, router };
}

export function profileModel(
  setup: ModelSetup,
  name: string,
  wanted: string,
  thinking: ThinkingLevel,
  clamp = false,
): { model: Model<Api>; thinking: ThinkingLevel } {
  const model =
    wanted === spec(setup.model)
      ? setup.model
      : lookup(setup.direct, name, wanted);
  if (clamp) thinking = clampThinkingLevel(model, thinking);
  supported(name, model, thinking);
  return { model, thinking };
}

export function chatgptModel(setup: ModelSetup): Model<Api> | null {
  if (setup.model.provider === CHATGPT_PROVIDER) return setup.model;
  return setup.direct.getModel(CHATGPT_PROVIDER, CHATGPT_MODEL) ?? null;
}

export function webModels(setup: ModelSetup, chat?: string | null): string[] {
  const codex = chatgptModel(setup);
  const choices = [
    chat,
    ...setup.direct
      .getProviders()
      .flatMap(({ id }) => setup.direct.getModels(id).map(spec)),
    spec(setup.model),
    codex && spec(codex),
  ];
  return [...new Set(choices)].filter((choice): choice is string => {
    if (!choice) return false;
    const slash = choice.indexOf('/');
    return (
      slash > 0 &&
      !!setup.direct.getModel(choice.slice(0, slash), choice.slice(slash + 1))
    );
  });
}

function latestChatGPTChoices(choices: readonly string[]): Set<string> {
  const remaining = new Map<string, number>();
  const latest = new Set<string>();
  for (const choice of [...choices].sort((a, b) =>
    b.localeCompare(a, 'en', { numeric: true }),
  )) {
    const tier = /^openai-codex\/gpt-\d+(?:\.\d+)*-([a-z]+)$/.exec(choice)?.[1];
    if (!tier) continue;
    const slots = remaining.get(tier) ?? (tier === 'astra' ? 2 : 1);
    if (slots === 0) continue;
    latest.add(choice);
    remaining.set(tier, slots - 1);
  }
  return latest;
}

export function pickerModels(
  setup: ModelSetup,
  chat?: string | null,
): string[] {
  const choices = webModels(setup, chat);
  const latest = latestChatGPTChoices(choices);
  return choices.filter(
    (choice) =>
      !choice.startsWith(`${CHATGPT_PROVIDER}/`) || latest.has(choice),
  );
}

export function webModelCapabilities(
  setup: ModelSetup,
  models: readonly string[],
) {
  const textOnlyModels: string[] = [];
  const modelEfforts = Object.fromEntries(
    models.map((name) => {
      const model = lookup(setup.direct, 'web model', name);
      if (model.input.length === 1 && model.input[0] === 'text')
        textOnlyModels.push(name);
      return [name, getSupportedThinkingLevels(model)];
    }),
  );
  return { modelEfforts, textOnlyModels };
}

export async function refreshAperture(setup: ModelSetup, signal: AbortSignal) {
  const result = await setup.direct.refresh({
    providers: ['aperture'],
    allowNetwork: true,
    signal,
  });
  return !result.aborted && !result.errors.size;
}

export function webModelCatalog(
  setup: ModelSetup,
  chat: string | null | undefined,
  voice: string,
) {
  const availableWebModels: string[] = [];
  const pickerWebModels: string[] = [];
  const voiceChoices: string[] = [];
  const fallbackChoices: string[] = [];
  const capabilities = webModelCapabilities(setup, []);
  function replace(target: string[], values: string[]) {
    target.splice(0, target.length, ...values);
  }
  function sync() {
    const available = webModels(setup, chat);
    const picker = pickerModels(setup, chat);
    const next = webModelCapabilities(setup, available);
    replace(availableWebModels, available);
    replace(pickerWebModels, picker);
    replace(
      voiceChoices,
      [...new Set([voice, ...picker])].filter((name) =>
        available.includes(name),
      ),
    );
    if (setup.router?.status().fallback)
      replace(
        fallbackChoices,
        available.filter((name) => name.startsWith('aperture/')),
      );
    for (const key of Object.keys(capabilities.modelEfforts))
      delete capabilities.modelEfforts[key];
    Object.assign(capabilities.modelEfforts, next.modelEfforts);
    replace(capabilities.textOnlyModels, next.textOnlyModels);
  }
  sync();
  return {
    availableWebModels,
    pickerWebModels,
    voiceChoices,
    fallbackChoices,
    capabilities,
    sync,
  };
}
