import type { RuntimeLogPage } from '../adapters/deploy/contract.ts';
import type {
  AttemptLogCursor,
  AttemptLogEntry,
} from '../domain/attempt-log.ts';
import type { FunctionLogEntry } from '../functions/contract.ts';

export const ATTEMPT_STREAM_PATH = '/internal/streams/build-attempt';
export const RUNTIME_STREAM_PATH = '/internal/streams/runtime-log';
export const FUNCTION_LOG_STREAM_PATH = '/internal/streams/function-log';
export const STREAM_PATHS = [
  ATTEMPT_STREAM_PATH,
  RUNTIME_STREAM_PATH,
  FUNCTION_LOG_STREAM_PATH,
] as const;

export const ATTEMPT_LOG_TEXT_PATH = '/internal/streams/build-attempt.txt';

export interface AttemptStreamMessage {
  readonly kind: 'attempt';
  readonly entries: readonly AttemptLogEntry[];
  readonly cursor: AttemptLogCursor | null;
  readonly terminal: boolean;
}

export interface StreamErrorMessage {
  readonly kind: 'error';
  readonly message: string;
}

export type RuntimeStreamMessage = RuntimeLogPage | StreamErrorMessage;

export interface FunctionLogPage {
  readonly kind: 'function-log';
  readonly entries: readonly FunctionLogEntry[];
}

export type FunctionLogStreamMessage = FunctionLogPage | StreamErrorMessage;

export type StreamMessage =
  | AttemptStreamMessage
  | RuntimeStreamMessage
  | FunctionLogStreamMessage;
