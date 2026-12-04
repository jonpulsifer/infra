export const FUNCTION_TARGETS = [
  'cloudflare-workers',
  'cloud-run-functions',
] as const;

export type FunctionTarget = (typeof FUNCTION_TARGETS)[number];

export const FUNCTION_NAME_PATTERN = /^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export const FUNCTION_NAME_PREFIX = 'fn-';

export type FunctionEnv = Readonly<Record<string, string>>;

export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export const RESERVED_FUNCTION_NAMES: ReadonlySet<string> = new Set(['new']);

export function workloadName(name: string): string {
  return `${FUNCTION_NAME_PREFIX}${name}`;
}

export const FUNCTION_CONTRACT = 'export default { fetch(request, env) }';

export interface FunctionLogEntry {
  readonly at: string;
  readonly line: string;
  readonly level: 'log' | 'info' | 'warn' | 'error' | 'debug';
}

export class FunctionDeployError extends Error {
  override readonly name = 'FunctionDeployError';
}

export interface FunctionDeployer {
  readonly target: FunctionTarget;
  deploy(
    name: string,
    source: string,
    env: FunctionEnv,
  ): Promise<{ readonly url: string }>;
  remove(name: string): Promise<void>;
  tail(
    name: string,
    signal: AbortSignal,
  ): AsyncGenerator<FunctionLogEntry, void, void>;
}

export type FunctionDeployers = Readonly<
  Record<FunctionTarget, FunctionDeployer | null>
>;

export interface PreviewRequest {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface PreviewResult {
  readonly ok: boolean;
  readonly status: number | null;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly truncated: boolean;
  readonly error: string | null;
  readonly logs: readonly FunctionLogEntry[];
  readonly durationMs: number;
}

export const PREVIEW_TIMEOUT_MS = 10_000;

export const PREVIEW_BODY_LIMIT = 64 * 1024;
