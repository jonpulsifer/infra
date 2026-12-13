import { protocolError } from './protocol.ts';

const ORIGIN = 'http://127.0.0.1:8787';
const MAX_BYTES = 64 * 1024;
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export async function previewRequest(
  input: Record<string, unknown>,
  signal: AbortSignal,
) {
  const { path, method, body, contentType } = input;
  if (
    typeof path !== 'string' ||
    path.length > 4096 ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\')
  ) {
    throw protocolError('bad_request', 'expected a relative preview path');
  }
  const url = new URL(path, ORIGIN);
  if (url.origin !== ORIGIN || url.hash) {
    throw protocolError('bad_request', 'expected a relative preview path');
  }
  if (typeof method !== 'string' || !METHODS.includes(method)) {
    throw protocolError('bad_request', 'unsupported preview method');
  }
  if (
    body !== undefined &&
    (typeof body !== 'string' ||
      Buffer.byteLength(body) > MAX_BYTES ||
      method === 'GET' ||
      method === 'HEAD')
  ) {
    throw protocolError('bad_request', 'invalid preview request body');
  }
  if (
    contentType !== undefined &&
    (typeof contentType !== 'string' ||
      !/^[ -~]{1,256}$/.test(contentType))
  ) {
    throw protocolError('bad_request', 'invalid preview content type');
  }

  try {
    const response = await fetch(url, {
      method,
      body,
      headers:
        typeof contentType === 'string' ? { 'content-type': contentType } : {},
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    let truncated = false;
    if (reader) {
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const remaining = MAX_BYTES - bytes;
          text += decoder.decode(chunk.value.subarray(0, remaining), {
            stream: true,
          });
          bytes += chunk.value.length;
          if (bytes > MAX_BYTES) {
            truncated = true;
            break;
          }
        }
        text += decoder.decode();
      } finally {
        void reader.cancel().catch(() => {});
      }
    }
    return {
      status: response.status,
      contentType: response.headers.get('content-type')?.slice(0, 256) ?? null,
      body: text,
      truncated,
    };
  } catch {
    throw protocolError('unresponsive', 'the sandbox preview did not answer');
  }
}
