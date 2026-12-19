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
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
import { apertureProvider } from './aperture.ts';
import type { ModelSetup, ModelSetupOptions } from './brain-inputs.ts';
import { systemClock } from './clock.ts';
import { ConfigError } from './config.ts';
import { type Log, plain } from './log.ts';
import {
  CHATGPT_PROVIDER,
  routeModels,
  spec,
  unpriced,
  unroutedModels,
} from './route.ts';

export { CHATGPT_PROVIDER } from './route.ts';

export const MODEL_KEY_ENV = 'OPENCODE_API_KEY';
export const CHATGPT_MODEL = 'gpt-6-sol';

const glm54: Model<'openai-completions'> = {
  id: 'glm-5.4',
  name: 'GLM-5.4',
  api: 'openai-completions',
  provider: 'opencode-go',
  baseUrl: 'https://opencode.ai/inference/go/openai/v1',
  reasoning: true,
  input: ['text', 'image'],
  cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0 },
  contextWindow: 1_000_000,
  maxTokens: 131_072,
  compat: {
    supportsStore: false,
    supportsStrictMode: true,
    maxTokensField: 'max_tokens',
  },
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: 'max',
  },
};

export function defaultProviders(): Provider[] {
  const go = opencodeGoProvider();
  const catalog = go.getModels();
  return [
    catalog.some((model) => model.id === glm54.id)
      ? go
      : {
          ...go,
          getModels: () => [...catalog, glm54],
          getAllModels: () => [...(go.getAllModels?.() ?? catalog), glm54],
        },
    openaiCodexProvider(),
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
  keyFile,
  credentials,
  providers = defaultProviders(),
  log,
  clock = systemClock,
  metrics,
}: ModelSetupOptions): ModelSetup {
  const readKey = keyReader(keyFile, log);
  const direct = createModels({
    credentials,
    authContext: {
      env: (name) =>
        name === MODEL_KEY_ENV ? readKey() : Promise.resolve(undefined),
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

function keyReader(file: string, log: Log): () => Promise<string | undefined> {
  let failing = false;
  return async () => {
    let key: string | undefined;
    let problem = 'the file is empty';
    try {
      key = (await Bun.file(file).text()).trim() || undefined;
    } catch (error) {
      problem = plain(error);
    }
    if (key) {
      if (failing) log.info('model key readable again', { file });
      failing = false;
      return key;
    }
    if (!failing) log.warn('model key unreadable', { file, error: problem });
    failing = true;
    return undefined;
  };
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

const PICKER_OPENCODE_GO_MODELS: readonly string[] = [
  'deepseek-v4.1-flash',
  'deepseek-v4-pro',
  'qwen3.8-max',
  'gpt-6-luna',
  'claude-haiku-5-5',
  'glm-5.3',
  'glm-5.4',
  'kimi-k3.1-pro',
  'step-5',
  'hy4-flash',
];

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
  fallback?: string | null,
): string[] {
  const named = new Set(
    [chat, fallback, spec(setup.model)].filter((choice): choice is string =>
      Boolean(choice),
    ),
  );
  const choices = webModels(setup, chat);
  const latest = latestChatGPTChoices(choices);
  return choices.filter((choice) => {
    if (choice.startsWith(`${CHATGPT_PROVIDER}/`)) return latest.has(choice);
    if (!choice.startsWith('opencode-go/')) return true;
    return (
      named.has(choice) ||
      PICKER_OPENCODE_GO_MODELS.includes(choice.slice('opencode-go/'.length))
    );
  });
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
