import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { version } from '../package.json' with { type: 'json' };
import { KthxError, refusal } from './error.ts';

export interface Build {
  readonly version: string;
  readonly build: string;
  readonly date: string;
}

export const configDir = (): string =>
  join(
    process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), '.config'),
    'kthx',
  );

export function buildId(): string | null {
  try {
    const path = join(import.meta.dir, 'version.json');
    if (!existsSync(path)) return null;
    const read = JSON.parse(readFileSync(path, 'utf8')) as Partial<Build>;
    return typeof read.build === 'string'
      ? `${read.version ?? version}+${read.build}`
      : null;
  } catch {
    return null;
  }
}

export const versionLine = (): string => {
  const id = buildId();
  return id === null ? `${version} · dev` : id.replace('+', ' · ');
};

const DAY = 24 * 60 * 60 * 1000;
const CAP_MS = 1500;

const updateFile = () => join(configDir(), 'update.json');

interface Seen {
  readonly at: number;
  readonly build: string | null;
}

function remember(build: string | null): void {
  try {
    mkdirSync(configDir(), { recursive: true, mode: 0o700 });
    writeFileSync(
      updateFile(),
      `${JSON.stringify({ at: Date.now(), build } satisfies Seen)}\n`,
    );
  } catch {}
}

async function apexBuild(origin: string): Promise<string | null> {
  try {
    const path = updateFile();
    if (existsSync(path)) {
      const seen = JSON.parse(readFileSync(path, 'utf8')) as Partial<Seen>;
      if (
        typeof seen.at === 'number' &&
        (typeof seen.build === 'string' || seen.build === null) &&
        Date.now() - seen.at < DAY
      ) {
        return seen.build;
      }
    }
  } catch {}
  const build = await fetch(`${origin}/cli/kthx.tgz`, {
    method: 'HEAD',
    signal: AbortSignal.timeout(CAP_MS),
  })
    .then((response) =>
      response.ok ? response.headers.get('x-kthx-build') : null,
    )
    .catch(() => null);
  remember(build);
  return build;
}

export function updateNudge(ask: {
  readonly origin: string;
  readonly mine: string | null;
  readonly command: string | undefined;
  readonly versionAsked: boolean;
}): Promise<string | null> {
  if (
    ask.mine === null ||
    ask.command === 'upgrade' ||
    ask.versionAsked ||
    process.env.KTHX_NO_UPDATE_CHECK === '1' ||
    process.stdout.isTTY !== true
  ) {
    return Promise.resolve(null);
  }
  return apexBuild(ask.origin).then((theirs) =>
    theirs === null || theirs === ask.mine
      ? null
      : '  update available — kthx upgrade',
  );
}

export async function upgrade(origin: string): Promise<void> {
  const from = buildId() ?? `${version}+dev`;
  const url = `${origin}/cli/kthx.tgz`;
  const response = await fetch(url).catch((cause: Error) => {
    throw new KthxError('UNREACHABLE', `${url}: ${cause.message}`);
  });
  if (!response.ok) throw await refusal(response);
  const to = response.headers.get('x-kthx-build');
  const dir = mkdtempSync(join(tmpdir(), 'kthx-'));
  const file = join(dir, 'kthx.tgz');
  try {
    await Bun.write(file, await response.arrayBuffer());
    await Bun.$`bun add -g ${file}`.quiet().catch((cause: Error) => {
      const why = (cause as { stderr?: Buffer }).stderr?.toString().trim();
      throw new KthxError(
        'UPGRADE_FAILED',
        `bun add -g: ${why || cause.message}`,
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(updateFile(), { force: true });
  }
  console.log(`  ${from} → ${to ?? 'installed'}`);
  console.log(
    '  upgraded the bun add -g install; any other copy of kthx is untouched',
  );
}
