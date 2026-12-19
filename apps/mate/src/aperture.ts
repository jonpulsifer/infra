import {
  createProvider,
  type Model,
  type StreamOptions,
} from '@earendil-works/pi-ai';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';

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

function anonymous(options?: StreamOptions) {
  const send = options?.fetch ?? globalThis.fetch;
  // pi requires a key and the SDK can add ambient headers. Allow only the wire format.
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

export function apertureProvider() {
  const responses = openAIResponsesApi();
  return createProvider({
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
      stream: (_, context, options) =>
        responses.stream(luna, context, anonymous(options)),
      streamSimple: (_, context, options) =>
        responses.streamSimple(luna, context, anonymous(options)),
    },
  });
}
