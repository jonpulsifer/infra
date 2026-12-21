import { existsSync } from 'node:fs';
import type { Connect } from '@repo/mate-voice-speech';
import type { BridgedTool } from './brain-inputs.ts';
import { type Clock, systemClock } from './clock.ts';
import type { EdgeConfig } from './config.ts';
import { DEVICE_TALK_PATH, deviceCall } from './device-call.ts';
import type { Log } from './log.ts';
import { createMcpBridge } from './mcp.ts';
import { type TalkSocketData, talkHandlers } from './web-call.ts';

export interface EdgeDeps {
  readonly clock?: Clock;
  readonly connect?: Connect;
  readonly readKey?: () => Promise<string>;
  readonly readDeviceToken?: () => Promise<string>;
  readonly keyPresent?: () => boolean;
  readonly tokenPresent?: () => boolean;
  readonly deviceTools?: () => readonly BridgedTool[] | undefined;
  readonly log: Log;
}

export interface EdgeServer {
  readonly port: number;
  readonly webPort: number;
  stop(): Promise<void>;
}

export function startEdge(config: EdgeConfig, deps: EdgeDeps): EdgeServer {
  const clock = deps.clock ?? systemClock;
  const mcp = config.mcp
    ? createMcpBridge({
        name: 'gateway',
        prefix: '',
        url: config.mcp.url,
        ...(config.mcp.tokenFile ? { tokenFile: config.mcp.tokenFile } : {}),
        clock,
        log: deps.log,
      })
    : null;
  mcp?.start();
  const handlers = talkHandlers({
    config: config.voice,
    clock,
    log: deps.log,
    deviceTools: () => deps.deviceTools?.() ?? mcp?.tools() ?? [],
    work: () => null,
    transcript: () => {},
    ...(deps.connect ? { connect: deps.connect } : {}),
    ...(deps.readKey ? { readKey: deps.readKey } : {}),
    ...(deps.keyPresent ? { keyPresent: deps.keyPresent } : {}),
  });
  const readDeviceToken =
    deps.readDeviceToken ??
    (() => Bun.file(config.deviceVoiceTokenFile).text());
  const tokenPresent =
    deps.tokenPresent ?? (() => existsSync(config.deviceVoiceTokenFile));

  const healthServer = Bun.serve({
    port: config.port,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname !== '/healthz') {
        return new Response('not found', { status: 404 });
      }
      return handlers.deviceAvailable() && tokenPresent()
        ? new Response('ok')
        : new Response('device voice unavailable', { status: 503 });
    },
  });

  const webServer = Bun.serve<TalkSocketData>({
    port: config.webPort,
    maxRequestBodySize: 1_048_576,
    fetch(request, served) {
      const { pathname } = new URL(request.url);
      if (pathname === DEVICE_TALK_PATH) {
        return deviceCall(request, served, handlers, readDeviceToken);
      }
      return Response.json({ error: 'no such route' }, { status: 404 });
    },
    websocket: handlers.websocket,
  });

  deps.log.info('edge voice replica listening', {
    port: healthServer.port,
    webPort: webServer.port,
  });

  return {
    port: healthServer.port!,
    webPort: webServer.port!,
    async stop() {
      handlers.calls?.stop('restarting');
      await webServer.stop(true);
      await healthServer.stop(true);
      await mcp?.close();
    },
  };
}
