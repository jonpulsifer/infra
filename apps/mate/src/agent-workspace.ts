import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentWorkspace } from './agents.ts';
import type { TurnCredentials } from './credentials.ts';
import type { ExecutorClient } from './executor.ts';
import { shellWords } from './executor-env.ts';
import type { Skill } from './skills.ts';

export async function prepareAgentWorkspace(
  client: ExecutorClient,
  creds: TurnCredentials,
  workspace: AgentWorkspace,
  skills: ReadonlyMap<string, Skill>,
  turn: AbortSignal,
): Promise<void> {
  const cwd = client.hello.cwd;
  const signal = AbortSignal.any([turn, AbortSignal.timeout(180_000)]);
  const marker = `${cwd}/.mate-workspace-${workspace.key}`;
  if (await client.call('exists', { path: marker }, { signal })) return;
  const run = async (command: string, error: string) => {
    try {
      const result = await client.call(
        'exec',
        {
          command,
          cwd,
          timeout: 170,
          capture: { limits: { maxBytes: 1, maxLines: 1 } },
        },
        { signal },
      );
      if (result.exitCode === 0) return;
    } catch {
      signal.throwIfAborted();
    }
    throw new Error(error);
  };
  for (const { name } of workspace.repositories) {
    await creds.withCheckoutCredentials(client, name, () =>
      run(
        shellWords([
          'git',
          'clone',
          '--depth',
          '50',
          '--',
          `https://github.com/${name}.git`,
          name,
        ]),
        `could not clone ${name}`,
      ),
    );
  }
  for (const name of workspace.skills) {
    const skill = skills.get(name);
    if (!skill) throw new Error(`skill ${name} is unavailable`);
    await copySkill(
      client,
      dirname(skill.filePath),
      `${cwd}/.mate-skills/${name}`,
      signal,
    );
  }
  if (workspace.setup.trim()) {
    await run(
      shellWords(['bash', '--noprofile', '--norc', '-ec', workspace.setup]),
      'the agent’s workspace setup script failed',
    );
  }
  await client.call('writeFile', { path: marker, content: '' }, { signal });
}

async function copySkill(
  client: ExecutorClient,
  from: string,
  to: string,
  signal: AbortSignal,
): Promise<void> {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    signal.throwIfAborted();
    const source = join(from, entry.name);
    const path = `${to}/${entry.name}`;
    if (entry.isDirectory()) await copySkill(client, source, path, signal);
    if (!entry.isFile()) continue;
    const mode = (await stat(source)).mode & 0o111 ? 0o700 : 0o600;
    await client.call(
      'writeFiles',
      {
        files: [
          {
            path,
            content: (await readFile(source)).toString('base64'),
            encoding: 'base64',
            mode,
          },
        ],
        dirMode: 0o700,
      },
      { signal },
    );
  }
}
