import { describe, expect, test } from 'bun:test';
import {
  agentEmail,
  automationEmail,
  automationSlug,
  resolveTurnIdentity,
} from '../src/identity.ts';

describe('unified principal identity', () => {
  test('formats deterministic @kthx.dev agent and automation emails', () => {
    expect(agentEmail('operator')).toBe('operator-agent@kthx.dev');
    expect(agentEmail('Repo Reviewer_2', 'custom.zone')).toBe(
      'repo-reviewer-2-agent@custom.zone',
    );
    expect(agentEmail('coder-agent')).toBe('coder-agent@kthx.dev');

    expect(automationSlug({ name: 'Nightly Infra Audit!' })).toBe(
      'nightly-infra-audit',
    );
    expect(automationEmail('nightly-audit')).toBe(
      'automation-nightly-audit-agent@kthx.dev',
    );
    expect(automationEmail({ slug: 'automation-sync' })).toBe(
      'automation-sync-agent@kthx.dev',
    );
  });

  test('resolves automation before agent and tracks human initiator separately', () => {
    expect(
      resolveTurnIdentity({
        domain: 'kthx.dev',
        agentId: 'operator',
        automation: { id: 'a1', slug: 'daily-sites', name: 'Daily Sites' },
        humanLogin: 'Alice@Example.com',
      }),
    ).toEqual({
      kind: 'agent',
      email: 'automation-daily-sites-agent@kthx.dev',
      displayName: 'Daily Sites',
      agentId: 'operator',
      automationSlug: 'daily-sites',
      createdByHuman: 'alice@example.com',
    });

    expect(
      resolveTurnIdentity({
        agentId: 'researcher',
        humanLogin: 'bob@example.com',
      }),
    ).toEqual({
      kind: 'agent',
      email: 'researcher-agent@kthx.dev',
      displayName: 'researcher',
      agentId: 'researcher',
      createdByHuman: 'bob@example.com',
    });
  });
});
