import { timingSafeEqual } from 'node:crypto';
import type { TalkHandlers, Upgrader } from './web-call.ts';

export const DEVICE_TALK_PATH = '/talk/device';
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const SPEECH_PI = {
  id: 'voice-device:speechpi2',
  name: 'speechpi2',
  voiceId: null,
};

export async function deviceCall(
  request: Request,
  server: Upgrader,
  handlers: TalkHandlers,
  readToken: (() => Promise<string>) | null,
): Promise<Response | undefined> {
  if (!readToken) return new Response(null, { status: 404 });
  const key = await readToken().catch(() => null);
  const expected = key?.trim();
  if (!expected || !TOKEN.test(expected)) {
    return new Response(null, { status: 503 });
  }
  const supplied = /^Bearer (\S+)$/i.exec(
    request.headers.get('authorization') ?? '',
  )?.[1];
  if (
    !supplied ||
    !TOKEN.test(supplied) ||
    !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))
  ) {
    return new Response(null, { status: 401 });
  }
  if (
    request.method !== 'GET' ||
    request.headers.get('upgrade')?.toLowerCase() !== 'websocket'
  ) {
    return new Response(null, { status: 426 });
  }
  if (!handlers.deviceAvailable()) return new Response(null, { status: 503 });
  if (handlers.calls?.of(SPEECH_PI.id)?.open) {
    return new Response(null, { status: 409 });
  }
  return handlers.upgrade(
    request,
    server,
    SPEECH_PI,
    crypto.randomUUID(),
    'vector',
    [],
    'talk',
    true,
  );
}
