import {
  FUNCTION_CONTRACT,
  type FunctionEnv,
  type FunctionLogEntry,
  PREVIEW_BODY_LIMIT,
  type PreviewRequest,
} from './contract.ts';

interface PreviewJob {
  readonly file: string;
  readonly request: PreviewRequest;
  readonly env: FunctionEnv;
}

export type PreviewWorkerMessage =
  | { readonly kind: 'log'; readonly entry: FunctionLogEntry }
  | {
      readonly kind: 'done';
      readonly status: number;
      readonly headers: Record<string, string>;
      readonly body: string;
      readonly truncated: boolean;
    }
  | { readonly kind: 'error'; readonly message: string };

const worker = globalThis as unknown as {
  postMessage: (message: PreviewWorkerMessage) => void;
  onmessage: ((event: { data: PreviewJob }) => void) | null;
};

const LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

function render(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return value.stack ?? value.message;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

for (const level of LEVELS) {
  console[level] = (...args: unknown[]) => {
    worker.postMessage({
      kind: 'log',
      entry: {
        at: new Date().toISOString(),
        line: args.map(render).join(' '),
        level,
      },
    });
  };
}

const PREVIEW_ORIGIN = 'https://preview.local';

async function run(job: PreviewJob): Promise<void> {
  const module: unknown = await import(
    `${Bun.pathToFileURL(job.file).href}?t=${Date.now()}`
  );
  const handler = (module as { default?: { fetch?: unknown } }).default;
  if (handler === undefined || typeof handler.fetch !== 'function') {
    throw new Error(`the module does not \`${FUNCTION_CONTRACT}\``);
  }

  const method = job.request.method.toUpperCase();
  const request = new Request(
    new URL(job.request.path || '/', PREVIEW_ORIGIN),
    {
      method,
      headers: job.request.headers ?? {},
      ...(method === 'GET' ||
      method === 'HEAD' ||
      job.request.body === undefined
        ? {}
        : { body: job.request.body }),
    },
  );

  const response: unknown = await (
    handler.fetch as (
      request: Request,
      env: unknown,
      context: unknown,
    ) => unknown
  )(request, job.env, { waitUntil() {} });
  if (!(response instanceof Response)) {
    throw new Error(
      'the handler resolved with something other than a Response',
    );
  }

  const text = await response.text();
  worker.postMessage({
    kind: 'done',
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: text.slice(0, PREVIEW_BODY_LIMIT),
    truncated: text.length > PREVIEW_BODY_LIMIT,
  });
}

worker.onmessage = (event) => {
  run(event.data).catch((cause: unknown) => {
    worker.postMessage({
      kind: 'error',
      message:
        cause instanceof Error ? (cause.stack ?? cause.message) : String(cause),
    });
  });
};
