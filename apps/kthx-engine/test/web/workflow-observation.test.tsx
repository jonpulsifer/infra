import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkflowObservation } from '../../src/web/views/mate/workflow-observation.tsx';

test('shadow report explains unverified sources and distinguishes incomplete from clear scans', () => {
  const view = (advisoryCount: number | null) =>
    renderToStaticMarkup(
      <WorkflowObservation
        detail={{
          run: {
            id: 'r',
            name: 'dependency-maintenance-shadow',
            version: 1,
            status: 'human',
          },
          history: [],
          attempts: [],
          acknowledgmentAvailable: true,
          evidence: [
            {
              key: 'source-observation',
              data: {
                package: 'isbot',
                from: '5.2.5',
                to: '5.2.6',
                license: 'not-listed',
                registry: 'origin-missing',
                hooks: 'unknown',
                necessity: 'unknown',
                missing: ['necessity'],
                advisoryCount,
                advisoryIds: [],
              },
            },
          ],
        }}
      />,
    );
  expect(view(null)).toContain('Scan incomplete');
  expect(view(0)).toContain('No matching advisories');
  expect(view(0)).toContain('Lockfile omits registry origin');
  expect(view(0)).toContain('Unchanged, outside license allowlist');
});
