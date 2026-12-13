import { describe, expect, test } from 'bun:test';
import { verdict } from '../../src/web/views/operations/overview.tsx';

function counts(overrides: Partial<Parameters<typeof verdict>[0]> = {}) {
  return {
    apps: 6,
    liveApps: 6,
    failedApps: 0,
    inFlightApps: 0,
    failedDeploys: 0,
    failedBuilds: 0,
    runningBuilds: 0,
    attentionTargets: 0,
    ...overrides,
  };
}

describe('what the banner says', () => {
  test('a healthy installation scopes the live count to apps', () => {
    const { headline, lede } = verdict(counts());
    expect(headline).toBe('6 of 6 apps live.');
    expect(lede).toContain('No recent build or deploy failures.');
  });

  test('an empty installation is onboarding, not a zero', () => {
    const { headline, lede } = verdict(counts({ apps: 0, liveApps: 0 }));
    expect(headline).toBe('No apps yet.');
    expect(lede).toContain('Create an App');
  });

  test('one failing App is singular, several are plural', () => {
    expect(verdict(counts({ failedApps: 1, liveApps: 5 })).headline).toBe(
      'One app needs attention.',
    );
    expect(verdict(counts({ failedApps: 3, liveApps: 3 })).headline).toBe(
      '3 apps need attention.',
    );
  });

  test('a failed App reports the live count without assuming a previous release', () => {
    const { lede } = verdict(counts({ failedApps: 1, liveApps: 5 }));
    expect(lede).toContain('5 of 6 apps live. Review the flagged apps below.');
  });
});

describe('which fact wins when several are true', () => {
  test('a failed App outranks anything in flight', () => {
    const both = verdict(
      counts({ failedApps: 1, liveApps: 4, inFlightApps: 1, runningBuilds: 2 }),
    );
    expect(both.headline).toBe('One app needs attention.');
  });

  test('a failed App outranks an unhealthy Target', () => {
    const both = verdict(
      counts({ failedApps: 1, liveApps: 5, attentionTargets: 2 }),
    );
    expect(both.headline).toBe('One app needs attention.');
  });

  test('an unhealthy Target is named even while everything serves', () => {
    const { headline, lede } = verdict(counts({ attentionTargets: 1 }));
    expect(headline).toBe('6 of 6 apps live.');
    expect(lede).toContain('1 target needs attention');
  });

  test('and it is pluralised on its own count, not the App count', () => {
    expect(verdict(counts({ attentionTargets: 2 })).lede).toContain(
      '2 targets need attention',
    );
  });

  test('work in flight is reported once everything standing is healthy', () => {
    const { headline, lede } = verdict(
      counts({ inFlightApps: 1, liveApps: 5, runningBuilds: 2 }),
    );
    expect(headline).toBe('5 of 6 apps live.');
    expect(lede).toContain('1 app pending · 2 builds in progress');
  });

  test('one moving thing is singular', () => {
    expect(verdict(counts({ inFlightApps: 1, liveApps: 5 })).lede).toContain(
      '1 app pending',
    );
  });

  test('failures behind the ledger never claim something is down', () => {
    const { headline, lede } = verdict(
      counts({ failedDeploys: 4, failedBuilds: 2 }),
    );
    expect(headline).toBe('6 of 6 apps live.');
    expect(lede).toContain('Recent activity includes failures.');
  });
});

describe('the sentence is always a sentence', () => {
  test('every branch ends in a full stop and neither half is empty', () => {
    const cases = [
      counts({ apps: 0, liveApps: 0 }),
      counts(),
      counts({ failedApps: 1, liveApps: 5 }),
      counts({ failedApps: 2, liveApps: 4 }),
      counts({ attentionTargets: 1 }),
      counts({ inFlightApps: 1, liveApps: 5 }),
      counts({ runningBuilds: 1 }),
      counts({ failedDeploys: 1 }),
      counts({ failedBuilds: 1 }),
    ];
    for (const input of cases) {
      const { headline, lede } = verdict(input);
      expect(headline.length).toBeGreaterThan(0);
      expect(lede.length).toBeGreaterThan(0);
      expect(headline.endsWith('.')).toBe(true);
      expect(lede.endsWith('.')).toBe(true);
      expect(lede).not.toContain('undefined');
      expect(lede).not.toContain('NaN');
    }
  });
});
