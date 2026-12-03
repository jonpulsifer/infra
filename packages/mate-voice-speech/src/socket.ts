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

export type Connect = (
  url: string,
  headers: Record<string, string>,
) => SpeechSocket;

export interface SpeechLog {
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
}

export const CONNECTING = 0;
export const OPEN = 1;

export function socketUrl(api: string, path: string): URL {
  const url = new URL(path, api);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  return url;
}
