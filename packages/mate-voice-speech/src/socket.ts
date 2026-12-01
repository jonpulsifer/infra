/** What a session needs of a WebSocket, so a test can hand it a fake. */
export type SpeechSocket = Pick<
  WebSocket,
  | 'readyState'
  | 'send'
  | 'close'
  | 'onopen'
  | 'onmessage'
  | 'onclose'
  | 'onerror'
>;

/** Dials a socket with request headers: Bun's WebSocket takes them, the standard one does not. */
export type Connect = (
  url: string,
  headers: Record<string, string>,
) => SpeechSocket;

/** A log line carries counts and codes, never audio or words. */
export interface SpeechLog {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
}

export const CONNECTING = 0;
export const OPEN = 1;

/** The socket URL for `path` on the API's host. */
export function socketUrl(api: string, path: string): URL {
  const url = new URL(path, api);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  return url;
}
