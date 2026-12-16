import { expect, test } from 'bun:test';
import { context, impact } from './repository.js';

test('app context follows image names and keeps similarly named apps separate', () => {
  const files = [
    'apps/a/src/main.ts',
    'apps/a/test/main.test.ts',
    'apps/aa/src/main.ts',
    'docs/apps/a.md',
    'docs/apps/aa.md',
  ];
  const report = context(
    'a',
    files,
    { worker: ['clusters/site/worker.yaml'] },
    ['worker'],
  );
  expect(report.source.paths).toEqual(['apps/a/src/main.ts']);
  expect(report.tests.count).toBe(1);
  expect(report.docs.paths).toEqual(['docs/apps/a.md']);
  expect(report.manifests.paths).toEqual(['clusters/site/worker.yaml']);
  expect(() => context('../a', files, {}, [])).toThrow();
});
test('preflight routes lockfiles through CI impact and rejects ambiguous lines', () => {
  expect(impact(['terraform/netbox/folly/.terraform.lock.hcl'])).toContain(
    'terraform:terraform/netbox/folly',
  );
  expect(() => impact(['a\nb'])).toThrow();
});
