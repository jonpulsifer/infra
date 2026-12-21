import { constants, homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runCredCli } from './cred-broker.ts';
import { Daemon, type Fields, type Log, limitsFor } from './daemon.ts';
import { HANDS_VERSION } from './protocol.ts';
import { runServe } from './serve.ts';
import { secureStdio } from './tls.ts';

const USAGE =
  'usage: mate-hands --epoch N [--tls-stdio] [--cwd DIR] [--state-dir DIR] [--watchdog-ms MS] [--max-read-bytes N] [--shell PATH]\n       mate-hands --serve [--port PORT] [--health-port PORT] [--cwd DIR] [--state-dir DIR] [--watchdog-ms MS] [--max-read-bytes N] [--shell PATH]';
const DEFAULT_WATCHDOG_MS = 30_000;
const DEFAULT_MAX_READ_BYTES = 8 * 1024 * 1024;
const DEFAULT_SERVE_PORT = 9000;
const DEFAULT_HEALTH_PORT = 8080;

function line(level: string, msg: string, fields?: Fields): void {
  const entry = { ts: new Date().toISOString(), level, msg, ...fields };
  process.stderr.write(`${JSON.stringify(entry)}\n`);
}

const log: Log = {
  info: (msg, fields) => line('info', msg, fields),
  warn: (msg, fields) => line('warn', msg, fields),
};

function usage(problem: string): never {
  process.stderr.write(`mate-hands: ${problem}\n${USAGE}\n`);
  process.exit(64);
}

function args() {
  try {
    return parseArgs({
      options: {
        serve: { type: 'boolean' },
        port: { type: 'string' },
        'health-port': { type: 'string' },
        'tls-stdio': { type: 'boolean' },
        epoch: { type: 'string' },
        cwd: { type: 'string' },
        'state-dir': { type: 'string' },
        'watchdog-ms': { type: 'string' },
        'max-read-bytes': { type: 'string' },
        shell: { type: 'string' },
        version: { type: 'boolean' },
      },
    }).values;
  } catch (error) {
    return usage(error instanceof Error ? error.message : String(error));
  }
}

function positive(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    usage(`--${name} must be a positive integer`);
  }
  return parsed;
}

async function main(): Promise<void> {
  if (process.argv[2] === 'cred') {
    process.exit(await runCredCli(process.argv.slice(3)));
  }
  const values = args();
  if (values.version) {
    process.stdout.write(`mate-hands ${HANDS_VERSION}\n`);
    return;
  }
  const home = homedir();
  const stateHome = process.env.XDG_STATE_HOME || join(home, '.local', 'state');
  const cwd = resolve(values.cwd ?? process.cwd());
  const stateDir = resolve(
    values['state-dir'] ?? join(stateHome, 'mate-hands'),
  );
  const watchdogMs =
    positive(values['watchdog-ms'], 'watchdog-ms') ?? DEFAULT_WATCHDOG_MS;
  const maxReadBytes =
    positive(values['max-read-bytes'], 'max-read-bytes') ??
    DEFAULT_MAX_READ_BYTES;
  const shell = values.shell ?? '/bin/bash';
  if (values.serve) {
    const port = positive(values.port, 'port') ?? DEFAULT_SERVE_PORT;
    const healthPort =
      positive(values['health-port'], 'health-port') ?? DEFAULT_HEALTH_PORT;
    if (port > 65535) usage('--port must be between 1 and 65535');
    if (healthPort > 65535) usage('--health-port must be between 1 and 65535');
    const server = await runServe({
      port,
      healthPort,
      cwd,
      stateDir,
      shell,
      watchdogMs,
      maxReadBytes,
      log,
    });
    await new Promise<void>((resolveStop) => {
      let stopping = false;
      const stop = (signal: 'SIGTERM' | 'SIGINT') => {
        if (stopping) return;
        stopping = true;
        void server.close().finally(() => {
          resolveStop();
          process.exit(128 + constants.signals[signal]);
        });
      };
      process.on('SIGTERM', () => stop('SIGTERM'));
      process.on('SIGINT', () => stop('SIGINT'));
    });
    return;
  }
  const epoch = positive(values.epoch, 'epoch');
  if (epoch === undefined) usage('--epoch is required');
  const daemon = new Daemon(
    {
      epoch,
      cwd,
      home,
      tmp: tmpdir(),
      shell,
      stateDir,
      watchdogMs,
      limits: limitsFor(maxReadBytes),
      log,
      tlsStdio: Boolean(values['tls-stdio']),
      credBroker: process.env.MATE_HANDS_CRED_BROKER !== '0',
    },
    {
      ...(values['tls-stdio']
        ? await secureStdio()
        : { stdin: process.stdin, stdout: process.stdout }),
      exit: (code) => process.exit(code),
    },
  );
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      void daemon.stop(signal, 128 + constants.signals[signal]);
    });
  }
  await daemon.start();
}

try {
  await main();
} catch (error) {
  line('error', 'mate-hands failed to start', { error: String(error) });
  process.exit(1);
}
