import type { AgentWorkspace } from './agents.ts';
import { WORKSPACE } from './lease.ts';
import { type SandboxdClient, shellWords } from './sandboxd-client.ts';
import type { Skill } from './skills.ts';

export async function prepareAgentWorkspace(
  client: SandboxdClient,
  workspace: AgentWorkspace,
  skills: readonly Skill[],
  turn: AbortSignal,
): Promise<void> {
  const selected = skills.filter((skill) =>
    workspace.skills.includes(skill.name),
  );
  const cwd = WORKSPACE;
  const signal = AbortSignal.any([turn, AbortSignal.timeout(180_000)]);
  const marker = `${cwd}/.mate-workspace-${workspace.key}`;
  if (await client.exists(marker, signal)) return;
  const run = async (command: string, error: string) => {
    try {
      const result = await client.execute(
        { command: ['bash', '-lc', command], cwd },
        signal,
      );
      if (result.exitCode === 0) return;
    } catch {
      signal.throwIfAborted();
    }
    throw new Error(error);
  };
  for (const { name } of workspace.repositories) {
    await run(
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
    );
  }
  for (const skill of selected) {
    for (const { path, content, mode } of skill.files) {
      signal.throwIfAborted();
      const oct =
        mode !== undefined
          ? `0${mode.toString(8).padStart(3, '0')}`
          : undefined;
      await client.writeFile(
        `${cwd}/.mate-skills/${skill.name}/${path}`,
        Buffer.from(content, 'base64'),
        oct ? { mode: oct } : {},
        signal,
      );
    }
  }
  if (workspace.setup.trim()) {
    await run(
      shellWords(['bash', '--noprofile', '--norc', '-ec', workspace.setup]),
      'the agent’s workspace setup script failed',
    );
  }
  await client.writeFile(marker, '', {}, signal);
}
