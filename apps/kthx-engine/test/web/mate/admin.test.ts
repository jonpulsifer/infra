import { describe, expect, test } from 'bun:test';
import {
  codexBadge,
  isAutomationThread,
  partitionThreads,
  routeSummary,
} from '../../../src/web/views/mate/lib/admin.ts';
import type {
  CodexSnapshot,
  Thread,
} from '../../../src/web/views/mate/lib/types.ts';

function baseCodex(overrides: Partial<CodexSnapshot> = {}): CodexSnapshot {
  return {
    enabled: true,
    usesPrimary: true,
    model: 'openai-codex/gpt-6-sol',
    signIn: {
      state: 'good',
      expiresAt: '2026-12-14T12:00:00.000Z',
      expired: false,
    },
    route: {
      primary: 'openai-codex/gpt-6-sol',
      thinking: 'medium',
      fallback: { model: 'opencode-go/qwen3.8-max', thinking: 'medium' },
      now: { route: 'primary' },
      requests: { primary: 5, fallback: 0 },
    },
    pendingLogin: null,
    proof: null,
    lastError: null,
    ...overrides,
  };
}

describe('admin helpers', () => {
  test('partitions automation jobs separately from interactive conversations', () => {
    const threads: Thread[] = [
      {
        id: '1',
        title: 'Daily homelab check',
        profile: 'custodian',
        state: 'idle',
        updatedAt: '2026-12-04T22:00:00Z',
      },
      {
        id: '2',
        title: 'Fix DNS',
        profile: 'operator',
        state: 'idle',
        updatedAt: '2026-12-04T21:00:00Z',
      },
      {
        id: '3',
        title: 'Nightly dream',
        profile: 'dreamer',
        state: 'closed',
        updatedAt: '2026-12-04T07:00:00Z',
      },
    ];
    expect(isAutomationThread(threads[0]!)).toBe(true);
    expect(isAutomationThread(threads[1]!)).toBe(false);
    const { automation, conversations } = partitionThreads(threads);
    expect(automation.map((t) => t.id)).toEqual(['1', '3']);
    expect(conversations.map((t) => t.id)).toEqual(['2']);
  });

  test('derives clear status badges for each Codex connection state', () => {
    expect(codexBadge(baseCodex())).toEqual({
      label: 'Connected',
      tone: 'ok',
    });
    expect(codexBadge(baseCodex({ enabled: false }))).toEqual({
      label: 'Disabled',
      tone: 'muted',
    });
    expect(codexBadge(baseCodex({ signIn: { state: 'none' } }))).toEqual({
      label: 'Not connected',
      tone: 'warn',
    });
    expect(
      codexBadge(
        baseCodex({
          signIn: {
            state: 'good',
            expiresAt: '2026-12-01T00:00:00.000Z',
            expired: true,
          },
        }),
      ),
    ).toEqual({
      label: 'Token expired',
      tone: 'warn',
    });
    expect(
      codexBadge(
        baseCodex({
          signIn: {
            state: 'refused',
            at: '2026-12-04T00:00:00.000Z',
            by: 'refresh',
          },
        }),
      ),
    ).toEqual({
      label: 'Sign-in refused',
      tone: 'bad',
    });
    expect(
      codexBadge(
        baseCodex({
          pendingLogin: {
            state: 'waiting',
            verificationUri: 'https://auth.openai.com/codex/device',
            userCode: 'ABCD-1234',
            expiresAt: '2026-12-04T12:15:00.000Z',
          },
        }),
      ),
    ).toEqual({
      label: 'Waiting for sign-in',
      tone: 'warn',
    });
  });

  test('summarizes primary, paused, and error fallback routes', () => {
    expect(routeSummary(baseCodex())).toBe(
      'Routing requests to ChatGPT primary.',
    );
    expect(
      routeSummary(
        baseCodex({
          route: {
            primary: 'openai-codex/gpt-6-sol',
            thinking: 'medium',
            fallback: { model: 'opencode-go/qwen3.8-max', thinking: 'medium' },
            now: {
              route: 'fallback',
              reason: 'paused',
              message: 'ChatGPT is paused',
              since: '2026-12-04T12:00:00.000Z',
              retryAt: '2026-12-04T13:00:00.000Z',
              status: null,
            },
            requests: { primary: 1, fallback: 2 },
          },
        }),
      ),
    ).toContain('ChatGPT is paused until ');
    expect(
      routeSummary(
        baseCodex({
          route: {
            primary: 'openai-codex/gpt-6-sol',
            thinking: 'medium',
            fallback: { model: 'opencode-go/qwen3.8-max', thinking: 'medium' },
            now: {
              route: 'fallback',
              reason: 'auth',
              message: "mate's ChatGPT sign-in stopped working",
              since: '2026-12-04T12:00:00.000Z',
              retryAt: null,
              status: 401,
            },
            requests: { primary: 1, fallback: 2 },
          },
        }),
      ),
    ).toBe(
      "mate's ChatGPT sign-in stopped working (HTTP 401). Waiting for sign-in.",
    );
  });
});
