import { ConfigError } from './config.ts';
import { jsonLog as log } from './log.ts';
import { startRing } from './ring.ts';

const EXIT_CONFIG = 64;

function exitOnConfigError(error: unknown): never {
  if (error instanceof ConfigError) {
    log.error('config error', { error: error.message });
    process.exit(EXIT_CONFIG);
  }
  throw error;
}

await startRing(process.env, log).catch(exitOnConfigError);
