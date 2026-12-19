import { describe, expect, test } from 'bun:test';
import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import {
  type CredentialStore,
  InMemoryCredentialStore,
} from '@earendil-works/pi-ai';
import { ConfigError, readBrainConfig } from '../src/config.ts';
import {
  CHATGPT_PROVIDER,
  chatgptModel,
  createModelSetup,
  defaultProviders,
  pickerModels,
  profileModel,
  webModels,
} from '../src/model.ts';
import { RecordingLog } from './support.ts';

const SPEC = 'aperture/gpt-6-luna';
function setup(
  options: {
    spec?: string;
    thinking?: ThinkingLevel;
    fallbackSpec?: string | null;
    fallbackThinking?: ThinkingLevel | null;
    credentials?: CredentialStore;
    providers?: ReturnType<typeof defaultProviders>;
  } = {},
) {
  const log = new RecordingLog();
  const made = createModelSetup({
    spec: options.spec ?? SPEC,
    thinking: options.thinking ?? 'medium',
    fallbackSpec: options.fallbackSpec,
    fallbackThinking: options.fallbackThinking,
    credentials: options.credentials,
    providers: options.providers,
    log,
  });
  return { ...made, log };
}

const CODEX = 'openai-codex/gpt-6-sol';

async function apiKey(made: ReturnType<typeof setup>) {
  return (await made.models.getAuth(made.model))?.auth.apiKey;
}

describe('createModelSetup', () => {
  test('the catalog-selected default Sol resolves with the configured thinking level', () => {
    const config = readBrainConfig({});
    const made = setup({ spec: config.model, thinking: config.thinking });
    expect(`${made.model.provider}/${made.model.id}`).toBe(config.model);
    expect(made.thinking).toBe(config.thinking);
  });

  test('offers the registered model catalog', () => {
    const made = setup({ spec: CODEX, fallbackSpec: SPEC });
    const choices = webModels(made);
    expect(choices).toContain(CODEX);
    for (const provider of made.direct.getProviders()) {
      for (const model of made.direct.getModels(provider.id)) {
        expect(choices).toContain(`${model.provider}/${model.id}`);
      }
    }
    expect(
      made.direct
        .getProviders()
        .map((p) => p.id)
        .sort(),
    ).toEqual(['aperture', CHATGPT_PROVIDER]);
    expect(() =>
      profileModel(made, 'choice', 'opencode-go/gpt-6-luna', 'low'),
    ).toThrow(ConfigError);
  });

  test('resolves gpt-6-luna on the Aperture endpoint, with nothing routed', () => {
    const made = setup();
    expect(made.model.provider).toBe('aperture');
    expect(made.model.id).toBe('gpt-6-luna');
    expect(made.model.api).toBe('openai-responses');
    expect(made.model.input).toContain('image');
    expect(made.thinking).toBe('medium');
    expect(made.router).toBeNull();
    expect(made.models).not.toBe(made.direct);
    expect(made.models.getModel(CHATGPT_PROVIDER, 'gpt-6-sol')?.cost).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
  });

  test('routes gpt-6-sol first and gpt-6-luna after, at their own levels', () => {
    const made = setup({ spec: CODEX, fallbackSpec: SPEC });
    expect(made.model.provider).toBe(CHATGPT_PROVIDER);
    expect(made.model.id).toBe('gpt-6-sol');
    expect(made.model.baseUrl).toBe('https://chatgpt.com/backend-api');
    expect(made.models).not.toBe(made.direct);
    const route = made.router?.status();
    expect(route?.fallback?.model.id).toBe('gpt-6-luna');
    expect(route?.fallback?.thinking).toBe('medium');
    expect(made.log.entries).toEqual([]);
  });

  test("ChatGPT's list price is zeroed, so the cost metric stays the fallback's shadow", () => {
    const made = setup({ spec: CODEX, fallbackSpec: SPEC });
    expect(made.model.cost).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
    expect(made.models.getModel(CHATGPT_PROVIDER, 'gpt-6-sol')?.cost).toEqual(
      made.model.cost,
    );
    expect(
      made.direct.getModel(CHATGPT_PROVIDER, 'gpt-6-sol')?.cost.output,
    ).toBe(10);
    expect(made.models.getModel('aperture', 'gpt-6-luna')?.cost.output).toBe(0);
  });

  test.each([
    'aperture/no-such-model',
    'openai-codex/no-such-model',
    'anthropic/claude-opus-4-7',
    'gpt-6-luna',
    'aperture/',
  ])('refuses %s', (spec) => {
    expect(() => setup({ spec })).toThrow(ConfigError);
  });

  test.each<[string, string | null, ThinkingLevel | null, string]>([
    [CODEX, CODEX, null, 'MATE_FALLBACK_MODEL must differ from MATE_MODEL'],
    [
      SPEC,
      'aperture/gpt-6-luna',
      null,
      'MATE_FALLBACK_MODEL answers when ChatGPT cannot, so MATE_MODEL must be openai-codex/<model>',
    ],
    [CODEX, 'aperture/no-such-model', null, 'which pi-ai does not list'],
    [
      CODEX,
      SPEC,
      'minimal',
      `MATE_FALLBACK_THINKING=minimal is not a level ${SPEC} supports: off, low, medium, high, xhigh, max`,
    ],
  ])(
    'refuses %s falling back to %s at %p',
    (spec, fallbackSpec, fallbackThinking, why) => {
      expect(() => setup({ spec, fallbackSpec, fallbackThinking })).toThrow(
        why,
      );
    },
  );

  test("an unset fallback level is the fallback's nearest to MATE_THINKING", () => {
    const made = setup({
      spec: CODEX,
      thinking: 'minimal',
      fallbackSpec: SPEC,
    });
    expect(made.thinking).toBe('minimal');
    expect(made.router?.status().fallback?.thinking).toBe('low');
    const high = setup({
      spec: CODEX,
      thinking: 'minimal',
      fallbackSpec: SPEC,
      fallbackThinking: 'high',
    });
    expect(high.router?.status().fallback?.thinking).toBe('high');
  });

  test('a fallback with the smaller context window is warned of, since compaction follows the primary', () => {
    const made = setup({
      spec: 'openai-codex/gpt-6.2-sol',
      fallbackSpec: SPEC,
    });
    expect(
      made.log.of('the fallback model has the smaller context window'),
    ).toEqual([
      expect.objectContaining({
        level: 'warn',
        fields: expect.objectContaining({
          primaryWindow: 500_000,
          fallbackWindow: 272_000,
        }),
      }),
    ]);
  });
  test('voice Luna resolves subscription credentials and supports thinking off', async () => {
    const credentials = new InMemoryCredentialStore();
    const made = setup({
      spec: CODEX,
      credentials,
      fallbackSpec: 'aperture/gpt-6-luna',
    });
    const { model } = profileModel(
      made,
      'MATE_VOICE_MODEL',
      'openai-codex/gpt-6-luna',
      'off',
    );
    expect(model.api).toBe('openai-codex-responses');
    await credentials.modify(CHATGPT_PROVIDER, async () => ({
      type: 'oauth',
      access: 'fixture',
      refresh: 'fixture',
      expires: Date.now() + 86400000,
    }));
    expect((await made.models.getAuth(model))?.auth.apiKey).toBe('fixture');
    const backup = made.router?.status().fallback;
    if (!backup) throw new Error('Missing fallback');
    made.router?.setFallback(
      profileModel(made, 'fallbackModel', 'openai-codex/gpt-6-luna', 'low'),
    );
    expect(made.router?.status().fallback?.model.provider).toBe('openai-codex');
    made.router?.setFallback(backup);
    expect(made.router?.status().fallback?.model.provider).toBe('aperture');
  });

  test("the Deployment's model settings build, so mate boots on them", async () => {
    const deployment = Bun.YAML.parse(
      await Bun.file(
        new URL(
          '../../../clusters/offsite/apps/mate/deployment.yaml',
          import.meta.url,
        ),
      ).text(),
    ) as {
      spec: {
        template: {
          spec: {
            containers: {
              name: string;
              env: { name: string; value?: string }[];
            }[];
          };
        };
      };
    };
    const crew = deployment.spec.template.spec.containers.find(
      (container) => container.name === 'mate',
    );
    const env: Record<string, string> = {};
    for (const { name, value } of crew?.env ?? []) {
      if (!name.startsWith('MATE_') || value === undefined) continue;
      env[name] = value.replace(
        /\$\((MATE_\w+)\)/g,
        (ref, key: string) => env[key] ?? ref,
      );
    }
    const brain = readBrainConfig(env);
    const made = setup({
      spec: brain.model,
      thinking: brain.thinking,
      fallbackSpec: brain.fallbackModel,
      fallbackThinking: brain.fallbackThinking,
    });
    expect(brain.chatModel).toBe('openai-codex/gpt-6-luna');
    expect(brain.fallbackModel).toBe('aperture/gpt-6-luna');
    expect(made.log.entries).toEqual([
      {
        level: 'warn',
        msg: 'the fallback model has the smaller context window',
        fields: {
          primary: brain.model,
          primaryWindow: made.model.contextWindow,
          fallback: brain.fallbackModel,
          fallbackWindow: 272000,
        },
      },
    ]);
  });

  test('ChatGPT with no fallback still routes, to zero its price', () => {
    const made = setup({ spec: CODEX, fallbackSpec: null });
    expect(made.router?.status().fallback).toBeNull();
    expect(made.model.cost.input).toBe(0);
  });

  test.each<ThinkingLevel>(['minimal'])(
    'refuses thinking %s, naming the levels the model takes',
    (thinking) => {
      expect(() => setup({ spec: SPEC, thinking })).toThrow(
        new ConfigError(
          `MATE_THINKING=${thinking} is not a level ${SPEC} supports: off, low, medium, high, xhigh, max`,
        ),
      );
    },
  );

  test('signs ChatGPT in through the credential store', async () => {
    const credentials = new InMemoryCredentialStore();
    const made = setup({ credentials });
    const chatgpt = chatgptModel(made);
    expect(chatgpt?.provider).toBe(CHATGPT_PROVIDER);
    expect(chatgpt?.id).toBe('gpt-6-sol');
    expect(chatgpt?.baseUrl).toBe('https://chatgpt.com/backend-api');
    expect(await made.models.getAuth(CHATGPT_PROVIDER)).toBeUndefined();

    await credentials.modify(CHATGPT_PROVIDER, async () => ({
      type: 'oauth',
      access: 'access-token',
      refresh: 'refresh-token',
      expires: Date.now() + 86_400_000,
    }));
    expect((await made.models.getAuth(CHATGPT_PROVIDER))?.auth.apiKey).toBe(
      'access-token',
    );
    expect(await apiKey(made)).toBe('unused');
  });

  test('rejects retired primary and fallback even with the legacy key path', () => {
    const config = readBrainConfig({ MATE_MODEL_KEY_FILE: '/missing' });
    expect(config).not.toHaveProperty('modelKeyFile');
    const retired = 'opencode-go/gpt-6-luna';
    expect(() => setup({ spec: retired })).toThrow(ConfigError);
    expect(() => setup({ spec: CODEX, fallbackSpec: retired })).toThrow(
      ConfigError,
    );
  });
});

describe('pickerModels', () => {
  test('offers the newest ChatGPT model per tier (two for Astra), and leaves the rest out', () => {
    const made = setup({
      providers: defaultProviders().map((provider) => {
        if (provider.id !== CHATGPT_PROVIDER) return provider;
        const template = provider
          .getModels()
          .find(({ id }) => id === 'gpt-6-sol');
        if (!template) throw new Error('missing Sol fixture');
        return {
          ...provider,
          getModels: () =>
            [
              'gpt-6-sol',
              'gpt-6.10-sol',
              'gpt-6.2-sol',
              'gpt-6-astra',
              'gpt-6.2-astra',
              'gpt-6.3-astra',
              'gpt-5.6-luna',
              'gpt-6-luna',
              'gpt-6.1-terra',
            ].map((id) => ({ ...template, id })),
        };
      }),
    });
    const choices = pickerModels(made);
    const all = webModels(made);
    expect(choices).toContain(SPEC);
    expect(choices.some((s) => s.startsWith('opencode-go/'))).toBe(false);
    expect(
      choices.filter((one) => one.startsWith(`${CHATGPT_PROVIDER}/`)).sort(),
    ).toEqual([
      'openai-codex/gpt-6-luna',
      'openai-codex/gpt-6.1-terra',
      'openai-codex/gpt-6.10-sol',
      'openai-codex/gpt-6.2-astra',
      'openai-codex/gpt-6.3-astra',
    ]);
    expect(all).toContain(CODEX);
    for (const choice of choices) expect(all).toContain(choice);
    expect(new Set(choices).size).toBe(choices.length);
  });

  test('names the chat and fallback models the deployment configures', () => {
    const made = setup({ spec: CODEX, fallbackSpec: SPEC });
    const choices = pickerModels(made, 'openai-codex/gpt-6-luna');
    expect(choices).toContain(SPEC);
    expect(choices).toContain('openai-codex/gpt-6-luna');
  });
});

describe('profileModel', () => {
  test("MATE_MODEL's own spec is the lane's model, so the router still sees it", () => {
    const routed = setup({ spec: CODEX, fallbackSpec: SPEC });
    const own = profileModel(routed, 'profile p', CODEX, 'low');
    expect(own.model).toBe(routed.model);
    expect(own.model.cost.input).toBe(0);
    expect(own.thinking).toBe('low');
  });

  test('another catalog model goes straight to its provider', () => {
    const made = setup({ spec: CODEX, fallbackSpec: SPEC });
    const own = profileModel(
      made,
      'profile p',
      'aperture/gpt-6-luna',
      'medium',
    );
    expect(own.model).toBe(
      made.direct.getModel('aperture', 'gpt-6-luna') as typeof own.model,
    );
    expect(own.thinking).toBe('medium');
  });

  test('refuses a level the model does not support, and a model the catalog lacks', () => {
    const made = setup();
    expect(() => profileModel(made, 'profile p', SPEC, 'minimal')).toThrow(
      new ConfigError(
        `profile p=minimal is not a level ${SPEC} supports: off, low, medium, high, xhigh, max`,
      ),
    );
    expect(() =>
      profileModel(made, 'profile p', 'aperture/no-such-model', 'medium'),
    ).toThrow(ConfigError);
  });
});
