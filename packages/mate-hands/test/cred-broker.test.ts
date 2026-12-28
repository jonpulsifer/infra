import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  parseGitHubRepoFromPath,
  parseGitHubRepoFromRemote,
  requestCredOverSocket,
} from '../src/cred-broker.ts';
import {
  applyUpdate,
  type CredRequest,
  type Hello,
  type ShellOutputView,
} from '../src/protocol.ts';
import { Hands, MAIN, removeScratch } from './support.ts';

afterEach(() => {
  removeScratch();
});

async function runExecWithOutput(hands: Hands, command: string) {
  const { id, answer } = hands.start('exec', { updates: true, command });
  const settled = await answer;
  const view = hands
    .updatesFor(id)
    .reduce<ShellOutputView | undefined>(applyUpdate, undefined);
  return { settled, text: view?.text ?? '' };
}

describe('mate-hands credential broker', () => {
  test('advertises mode-0600 credSocket and proxies git, github, and kthx requests over pipe', async () => {
    const hands = new Hands();
    const seen: CredRequest[] = [];
    hands.onHostRequest = (req) => {
      seen.push(req);
      if (req.kind === 'git' || req.kind === 'github') {
        return {
          ok: true,
          token: `ghs_test_${req.repo ?? 'default'}`,
          username: 'x-access-token',
          expiresAt: '2026-12-13T06:00:00.000Z',
        };
      }
      return {
        ok: true,
        token: `kthx_st_${req.site ?? 'all'}`,
        apiUrl: 'https://kthx.test',
        expiresAt: '2026-12-13T06:10:00.000Z',
      };
    };

    const hello = await hands.result<Hello>('hello');
    expect(hello.protocol).toBe(2);
    expect(hello.credSocket).toBeTruthy();
    const socketPath = hello.credSocket as string;
    const mode = statSync(socketPath).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(statSync(dirname(socketPath)).mode & 0o777).toBe(0o700);

    const direct = await requestCredOverSocket(socketPath, {
      kind: 'github',
      repo: 'jonpulsifer/infra',
    });
    expect(direct).toEqual({
      ok: true,
      token: 'ghs_test_jonpulsifer/infra',
      username: 'x-access-token',
      expiresAt: '2026-12-13T06:00:00.000Z',
    });

    const execGit = await runExecWithOutput(
      hands,
      `printf 'protocol=https\\nhost=github.com\\npath=jonpulsifer/infra.git\\n\\n' | ${process.execPath} ${MAIN} cred git get`,
    );
    expect(execGit.settled).toMatchObject({ result: { exitCode: 0 } });
    expect(execGit.text).toContain('username=x-access-token');
    expect(execGit.text).toContain('password=ghs_test_jonpulsifer/infra');

    const execGh = await runExecWithOutput(
      hands,
      `${process.execPath} ${MAIN} cred github --repo org/app`,
    );
    expect(execGh.settled).toMatchObject({ result: { exitCode: 0 } });
    expect(execGh.text.trim()).toBe('ghs_test_org/app');

    const execKthx = await runExecWithOutput(
      hands,
      `${process.execPath} ${MAIN} cred kthx --site demo --role editor --json`,
    );
    expect(execKthx.settled).toMatchObject({ result: { exitCode: 0 } });
    expect(JSON.parse(execKthx.text)).toMatchObject({
      ok: true,
      token: 'kthx_st_demo',
      apiUrl: 'https://kthx.test',
    });

    expect(seen).toHaveLength(4);

    hands.end();
    await hands.exited;
    expect(existsSync(socketPath)).toBe(false);
    expect(existsSync(dirname(socketPath))).toBe(false);
  });

  test('UniFi CLI forwards only an item ID and prints only the report', async () => {
    const hands = new Hands();
    const seen: CredRequest[] = [];
    hands.onHostRequest = (req) => {
      seen.push(req);
      return {
        ok: true,
        token: 'fixture-must-not-print',
        report: { activeClients: 7 },
      };
    };
    const hello = await hands.result<Hello>('hello');
    const bad = await requestCredOverSocket(hello.credSocket as string, {
      kind: 'unifi',
      item: '../all',
    });
    expect(bad.ok).toBe(false);
    const item = 'a'.repeat(26);
    const result = await runExecWithOutput(
      hands,
      `OP_UNIFI_ITEM=${item} ${process.execPath} ${MAIN} cred unifi`,
    );
    expect(result.settled).toMatchObject({ result: { exitCode: 0 } });
    expect(JSON.parse(result.text)).toEqual({ activeClients: 7 });
    expect(seen).toEqual([{ kind: 'unifi', item }]);
    hands.end();
    await hands.exited;
  });

  test('denies gracefully when host broker denies or disconnects', async () => {
    const hands = new Hands();
    hands.onHostRequest = () => ({ ok: false, error: 'repo not allowed' });
    const hello = await hands.result<Hello>('hello');
    const socketPath = hello.credSocket as string;

    const denied = await requestCredOverSocket(socketPath, {
      kind: 'git',
      host: 'github.com',
      repo: 'forbidden/repo',
    });
    expect(denied).toEqual({ ok: false, error: 'repo not allowed' });

    const execDenied = await runExecWithOutput(
      hands,
      `${process.execPath} ${MAIN} cred github --repo forbidden/repo`,
    );
    expect(execDenied.settled).toMatchObject({ result: { exitCode: 1 } });
    expect(execDenied.text).toContain('repo not allowed');

    hands.end();
    await hands.exited;
  });

  test('parses github owner/repo from git paths and remotes', () => {
    expect(parseGitHubRepoFromPath('/JonPulsifer/Infra.git')).toBe(
      'jonpulsifer/infra',
    );
    expect(
      parseGitHubRepoFromRemote('https://github.com/jonpulsifer/infra.git'),
    ).toBe('jonpulsifer/infra');
    expect(
      parseGitHubRepoFromRemote('git@github.com:jonpulsifer/infra.git'),
    ).toBe('jonpulsifer/infra');
    expect(parseGitHubRepoFromRemote('https://gitlab.com/a/b.git')).toBeNull();
  });
});
