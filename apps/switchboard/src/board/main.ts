import { readFileSync } from 'node:fs';
import { ConfigError } from '../config.ts';
import type { Log } from '../log.ts';
import { AriClient } from './ari.ts';
import { readBoardConfig } from './config.ts';
import { parseLinePlan } from './lines.ts';
import { BoardModel } from './model.ts';
import { createBoardApp } from './server.ts';

function readPlan(path: string) {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError(`SWITCHBOARD_PJSIP_CONF cannot be read: ${path}`);
  }
  const plan = parseLinePlan(text);
  if (plan.length === 0) {
    throw new ConfigError(`SWITCHBOARD_PJSIP_CONF names no lines: ${path}`);
  }
  return plan;
}

export async function startBoard(
  env: Record<string, string | undefined>,
  log: Log,
): Promise<void> {
  const config = readBoardConfig(env);
  const plan = readPlan(config.pjsipConf);
  const model = new BoardModel({
    plan,
    recentLimit: config.recentLimit,
    onEnded: (call) =>
      log.info('call ended', {
        direction: call.direction,
        line: call.line,
        verdict: call.verdict,
        trail: call.trail.join(' '),
        seconds: call.seconds,
        talkedSeconds: call.talkedSeconds,
      }),
  });
  new AriClient({ config, model, log }).start();
  const app = createBoardApp({ board: model });
  Bun.serve({
    port: config.port,
    hostname: '0.0.0.0',
    idleTimeout: 60,
    fetch: app.fetch,
  });
  log.info('switchboard board listening', {
    port: config.port,
    lines: plan.length,
  });
}
