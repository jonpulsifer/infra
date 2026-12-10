import { type ResolveAgentOptions, resolveAgentId } from './agent.ts';
import { type Config, ConfigError, readConfig } from './config.ts';
import type { Log } from './log.ts';
import { createApp, type MissionDeps, type PersonaDeps } from './server.ts';
import { readTargets } from './targets.ts';

export async function resolveMission(
  config: Config,
  log: Log,
  opts: Pick<ResolveAgentOptions, 'attempts' | 'delayMs' | 'sleep'> = {},
): Promise<MissionDeps | undefined> {
  const targets = readTargets(config.targetsDir, log);
  if (!config.missionToken || targets.size === 0) return undefined;
  try {
    const agentId = await resolveAgentId(
      {
        elevenlabsApiKey: config.elevenlabsApiKey,
        agentName: config.missionAgentName,
      },
      { log, envName: 'SWITCHBOARD_MISSION_AGENT_NAME', ...opts },
    );
    log.info('missions on', { targets: targets.size });
    return { agentId, targets };
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    log.error('missions off', { reason: error.message });
    return undefined;
  }
}

export async function resolvePersona(
  config: Config,
  log: Log,
  opts: Pick<ResolveAgentOptions, 'attempts' | 'delayMs' | 'sleep'> = {},
): Promise<PersonaDeps | undefined> {
  if (!config.personaToken) return undefined;
  const agents = new Map<string, string>();
  for (const name of config.personaAgentNames) {
    try {
      const agentId = await resolveAgentId(
        { elevenlabsApiKey: config.elevenlabsApiKey, agentName: name },
        { log, envName: 'SWITCHBOARD_PERSONA_AGENTS', ...opts },
      );
      agents.set(name, agentId);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      log.warn('persona agent skipped', { name, reason: error.message });
    }
  }
  if (agents.size === 0) {
    log.error('personas off', { reason: 'no agent resolved' });
    return undefined;
  }
  log.info('personas on', { agents: agents.size });
  return { agents };
}

export async function startRing(
  env: Record<string, string | undefined>,
  log: Log,
): Promise<void> {
  const config = readConfig(env);
  const agentId = await resolveAgentId(config, { log });
  const mission = await resolveMission(config, log);
  const persona = await resolvePersona(config, log);
  const app = createApp({
    config: { ...config, agentId },
    log,
    mission,
    persona,
  });
  Bun.serve({
    port: config.port,
    hostname: '0.0.0.0',
    maxRequestBodySize: 1024 * 1024,
    fetch: app.fetch,
  });
  log.info('switchboard listening', { port: config.port });
}
