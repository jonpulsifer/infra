import { describe, expect, test } from 'bun:test';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseKthxFile } from '../../src/domain/detection/kthx-file.ts';

const WORKFLOW = join(
  import.meta.dir,
  '../../../../.github/workflows/kthx-engine-build.yml',
);
const FRONTEND_STEP = 'Choose the frontend';
const SUBPATH = 'apps/view-counter';
const VIEW_COUNTER = join(
  import.meta.dir,
  '../../../../apps/view-counter/kthx.yaml',
);

async function frontendScript(): Promise<string> {
  const document = Bun.YAML.parse(await Bun.file(WORKFLOW).text()) as {
    jobs: { build: { steps: { name?: string; run?: string }[] } };
  };
  const step = document.jobs.build.steps.find((s) => s.name === FRONTEND_STEP);
  if (step?.run === undefined) {
    throw new Error(`${WORKFLOW} has no “${FRONTEND_STEP}” step with a script`);
  }
  return step.run;
}

type ArmRun = {
  code: number;
  output: string;
  dockerArgv: string[];
  config: unknown;
  outputs: string;
};

async function runArm(
  files: Readonly<Record<string, string>>,
  env: Readonly<Record<string, string>> = {},
): Promise<ArmRun> {
  const workspace = await mkdtemp(
    join(tmpdir(), 'kthx-engine-declaration-arm-'),
  );
  try {
    const root = join(workspace, 'bundle');
    for (const [name, contents] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), contents);
    }
    await mkdir(join(root, SUBPATH), { recursive: true });

    const argvPath = join(workspace, 'docker-argv');
    const shim = join(workspace, 'bin');
    await mkdir(shim, { recursive: true });
    await writeFile(
      join(shim, 'docker'),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(argvPath)}\n`,
    );
    await chmod(join(shim, 'docker'), 0o755);

    const outputPath = join(workspace, 'github-output');
    await writeFile(outputPath, '');

    const proc = Bun.spawn(['bash', '-c', await frontendScript()], {
      env: {
        ...process.env,
        PATH: `${shim}:${process.env.PATH ?? ''}`,
        ROOT: root,
        SUBPATH,
        FRONTEND: 'registry.example.test/zero-config:pinned',
        ARTIFACT_TYPE: 'image',
        GITHUB_OUTPUT: outputPath,
        RUNNER_TEMP: workspace,
        ...env,
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const code = await proc.exited;
    const output =
      (await new Response(proc.stdout).text()) +
      (await new Response(proc.stderr).text());

    const argv = await readFile(argvPath, 'utf8').catch(() => '');
    const configPath = join(workspace, 'railpack-plan', 'railpack-config.json');
    const config = await readFile(configPath, 'utf8')
      .then((text) => JSON.parse(text) as unknown)
      .catch(() => null);

    return {
      code,
      output,
      dockerArgv: argv === '' ? [] : argv.replace(/\n$/, '').split('\n'),
      config,
      outputs: await readFile(outputPath, 'utf8'),
    };
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
}

async function declared(
  document: string,
  file = 'kthx.yaml',
): Promise<{
  run: ArmRun;
  parsed: string | null;
}> {
  const run = await runArm({ [`${SUBPATH}/${file}`]: document });
  const proposal = parseKthxFile(document);
  return {
    run,
    parsed:
      proposal.build.frontend === 'railpack'
        ? proposal.build.buildCommand
        : null,
  };
}

function configuredCommand(run: ArmRun): string | null {
  if (run.config === null) return null;
  const config = run.config as {
    steps?: { build?: { commands?: unknown[] } };
  };
  const commands = config.steps?.build?.commands ?? [];
  expect(commands).toHaveLength(1);
  return commands[0] as string;
}

const RAILPACK = (command: string) =>
  [
    'version: 1',
    'component:',
    '  kind: service',
    'build:',
    '  frontend: railpack',
    `  command: ${command}`,
    '  outputDirectory: null',
    'watchPaths:',
    `  - ${SUBPATH}`,
    '',
  ].join('\n');

describe('the zero-config arm of “Choose the frontend”', () => {
  test('a declared command reaches railpack as a config file, in string form', async () => {
    const { run, parsed } = await declared(RAILPACK('go build -o out ./cmd'));
    expect(run.code).toBe(0);
    expect(run.dockerArgv).toContain('--config-file');
    expect(run.dockerArgv.at(-1)).toBe('../out/railpack-config.json');
    expect(configuredCommand(run)).toBe('go build -o out ./cmd');
    expect(configuredCommand(run)).toBe(parsed);
  });

  test('the demo App’s own declaration is the one that names its package', async () => {
    const { run, parsed } = await declared(
      await readFile(VIEW_COUNTER, 'utf8'),
      'spindrift.yaml',
    );
    expect(run.code).toBe(0);
    expect(configuredCommand(run)).toBe('go build -o out ./cmd');
    expect(configuredCommand(run)).toBe(parsed);
  });

  test('`command: null` builds exactly as it did before the declaration existed', async () => {
    const { run, parsed } = await declared(RAILPACK('null'));
    expect(parsed).toBeNull();
    expect(run.code).toBe(0);
    expect(run.dockerArgv).not.toContain('--config-file');
    expect(run.config).toBeNull();
    expect(run.dockerArgv.at(-1)).toBe('/out/railpack-plan.json');
  });

  test('a legacy spindrift.yaml is read when the scope has no kthx.yaml', async () => {
    const { run, parsed } = await declared(
      RAILPACK('go build -o out ./cmd'),
      'spindrift.yaml',
    );
    expect(run.code).toBe(0);
    expect(configuredCommand(run)).toBe('go build -o out ./cmd');
    expect(configuredCommand(run)).toBe(parsed);
  });

  test('kthx.yaml wins over a spindrift.yaml beside it', async () => {
    const run = await runArm({
      [`${SUBPATH}/kthx.yaml`]: RAILPACK('go build -o out ./cmd'),
      [`${SUBPATH}/spindrift.yaml`]: RAILPACK('make legacy'),
    });
    expect(run.code).toBe(0);
    expect(configuredCommand(run)).toBe('go build -o out ./cmd');
  });

  test('a files build that lifts names the kthx file it read for the lift step', async () => {
    const run = await runArm(
      { [`${SUBPATH}/spindrift.yaml`]: RAILPACK('null') },
      { ARTIFACT_TYPE: 'files', OUTPUT_DIRECTORY: 'dist' },
    );
    expect(run.code).toBe(0);
    expect(run.outputs).toContain('lift=dist\n');
    expect(run.outputs).toContain('declaration=spindrift.yaml\n');
  });

  test('no kthx file at all builds exactly as it did before', async () => {
    const run = await runArm({});
    expect(run.code).toBe(0);
    expect(run.dockerArgv).not.toContain('--config-file');
    expect(run.config).toBeNull();
  });

  test('a dockerfile declaration states no railpack command and is not read for one', async () => {
    const document = [
      'version: 1',
      'component:',
      '  kind: service',
      'build:',
      '  frontend: dockerfile',
      '  file: Dockerfile.release',
      'watchPaths:',
      `  - ${SUBPATH}`,
      '',
    ].join('\n');
    const { run, parsed } = await declared(document);
    expect(parsed).toBeNull();
    expect(run.code).toBe(0);
    expect(run.dockerArgv).not.toContain('--config-file');
  });

  test('a malformed declaration fails the build rather than guessing', async () => {
    const run = await runArm({
      [`${SUBPATH}/kthx.yaml`]: 'build:\n  frontend: railpack\n   nope: [\n',
    });
    expect(run.code).not.toBe(0);
    expect(run.dockerArgv).toEqual([]);
  });

  test('quotes, newlines and command substitution survive as data', async () => {
    const hostile = 'go build -o out ./cmd # "x" $(id) `id` $HOME';
    const { run, parsed } = await declared(RAILPACK(JSON.stringify(hostile)));
    expect(run.code).toBe(0);
    expect(parsed).toBe(hostile);
    expect(configuredCommand(run)).toBe(hostile);
  });

  test('a multi-line command stays one command and forges no output line', async () => {
    const document = [
      'version: 1',
      'component:',
      '  kind: service',
      'build:',
      '  frontend: railpack',
      '  command: |-',
      '    go build -o out ./cmd',
      '    context=/etc',
      '  outputDirectory: null',
      'watchPaths:',
      `  - ${SUBPATH}`,
      '',
    ].join('\n');
    const { run, parsed } = await declared(document);
    expect(run.code).toBe(0);
    expect(parsed).toBe('go build -o out ./cmd\ncontext=/etc');
    expect(configuredCommand(run)).toBe(parsed);
  });

  test.each(['kthx.yaml', 'spindrift.yaml'])(
    'a single quote is refused rather than silently re-split, naming %s',
    async (file) => {
      const { run } = await declared(RAILPACK("echo it's fine"), file);
      expect(run.code).not.toBe(0);
      expect(run.output).toContain(
        `::error::${file}: build.command cannot contain a single quote`,
      );
      expect(run.dockerArgv).toEqual([]);
    },
  );
});
