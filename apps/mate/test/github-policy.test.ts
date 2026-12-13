import { describe, expect, test } from 'bun:test';
import {
  isGithubPolicyWithin,
  narrowEnginePolicy,
  narrowGithubPolicy,
  narrowSitePolicy,
  permissionsForEntry,
  resolveRepoTokenRequest,
} from '../src/github-policy.ts';

describe('github per-repo policy & automation narrowing', () => {
  const parent = {
    mode: 'selected' as const,
    repos: [
      { repo: 'jonpulsifer/infra', preset: 'contribute' as const },
      { repo: 'jonpulsifer/kthx-apps', preset: 'read' as const },
    ],
  };

  test('expands presets cleanly', () => {
    expect(
      permissionsForEntry({ repo: 'jonpulsifer/infra', preset: 'contribute' }),
    ).toEqual({
      contents: 'write',
      metadata: 'read',
      issues: 'write',
      pull_requests: 'write',
      checks: 'read',
      actions: 'read',
    });
    expect(
      permissionsForEntry({
        repo: 'jonpulsifer/infra',
        preset: 'custom',
        permissions: { issues: 'write' },
      }),
    ).toEqual({ issues: 'write', metadata: 'read' });
  });

  test('enforces automation narrowing without widening', () => {
    expect(
      isGithubPolicyWithin(
        {
          mode: 'selected',
          repos: [{ repo: 'jonpulsifer/infra', preset: 'read' }],
        },
        parent,
      ),
    ).toBe(true);

    expect(
      isGithubPolicyWithin(
        {
          mode: 'selected',
          repos: [{ repo: 'jonpulsifer/infra', preset: 'maintain' }],
        },
        parent,
      ),
    ).toBe(false);

    expect(
      isGithubPolicyWithin(
        {
          mode: 'selected',
          repos: [{ repo: 'jonpulsifer/other', preset: 'read' }],
        },
        parent,
      ),
    ).toBe(false);

    expect(
      narrowGithubPolicy(parent, {
        mode: 'selected',
        repos: [
          { repo: 'jonpulsifer/infra', preset: 'maintain' },
          { repo: 'jonpulsifer/ungranted', preset: 'contribute' },
        ],
      }),
    ).toEqual({
      mode: 'selected',
      repos: [
        {
          repo: 'jonpulsifer/infra',
          preset: 'custom',
          permissions: {
            contents: 'write',
            metadata: 'read',
            issues: 'write',
            pull_requests: 'write',
            checks: 'read',
            actions: 'read',
          },
        },
      ],
    });
  });

  test('resolves single-repo requests and blocks ungranted or ceiling-excluded repos', () => {
    expect(resolveRepoTokenRequest(parent, 'jonpulsifer/kthx-apps')).toEqual({
      repo: 'jonpulsifer/kthx-apps',
      permissions: {
        contents: 'read',
        metadata: 'read',
        issues: 'read',
        pull_requests: 'read',
      },
    });
    expect(resolveRepoTokenRequest(parent, 'jonpulsifer/secret')).toEqual({
      error: 'Repository jonpulsifer/secret is not granted to this principal',
    });
    expect(
      resolveRepoTokenRequest(parent, 'jonpulsifer/infra', [
        'jonpulsifer/kthx-apps',
      ]),
    ).toEqual({
      error: 'Repository jonpulsifer/infra is outside the deployment allowlist',
    });
  });
});

test('a role override cannot drop an agent scope or make a disjoint scope unrestricted', () => {
  const agent = {
    role: 'viewer' as const,
    allowedApps: ['one', 'two'],
    allowedCommands: ['listApps'],
  };
  expect(
    narrowEnginePolicy(agent, { role: 'admin', allowedApps: ['two', 'three'] }),
  ).toEqual({ ...agent, allowedApps: ['two'] });
  expect(
    narrowEnginePolicy(agent, {
      role: 'viewer',
      allowedCommands: ['deployApp'],
    }).role,
  ).toBe('none');
  expect(
    narrowEnginePolicy(agent, { role: 'admin', allowedApps: ['other'] }).role,
  ).toBe('none');
  expect(
    narrowSitePolicy(
      { maxRole: 'viewer', allowedSites: ['notes'] },
      { maxRole: 'admin', allowedSites: ['tasks'] },
    ),
  ).toEqual({ maxRole: 'viewer', allowedSites: [] });
});
