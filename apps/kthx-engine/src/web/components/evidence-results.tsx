import type { ResourceCheck } from '../../commands/views.ts';
import {
  Test,
  type TestItemStatus,
  TestResults,
  TestResultsContent,
  TestResultsHeader,
  TestResultsProgress,
  TestResultsSummary,
  TestSuite,
  TestSuiteContent,
  TestSuiteName,
  TestSuiteStats,
} from '../ui/ai-elements/test-results.tsx';
import { CardTitle } from '../ui/card.tsx';

function toTestStatus(status: ResourceCheck['status']): TestItemStatus {
  switch (status) {
    case 'done':
      return 'passed';
    case 'failed':
      return 'failed';
    case 'running':
      return 'running';
    case 'unconfirmed':
      return 'skipped';
    case 'waiting':
      return 'waiting';
  }
}

interface EvidenceSuite {
  readonly name: string;
  readonly items: readonly ResourceCheck[];
}

export function EvidenceResults({
  title,
  suites,
}: {
  readonly title: string;
  readonly suites: readonly EvidenceSuite[];
}) {
  const all = suites.flatMap((suite) => suite.items);
  const passed = all.filter((item) => item.status === 'done').length;
  const failed = all.filter((item) => item.status === 'failed').length;
  const running = all.filter((item) => item.status === 'running').length;
  const unconfirmed = all.filter(
    (item) => item.status === 'unconfirmed',
  ).length;
  const skipped = all.filter((item) => item.status === 'waiting').length;

  return (
    <TestResults
      summary={{
        passed,
        failed,
        running,
        skipped,
        unconfirmed,
        total: all.length,
      }}
    >
      <TestResultsHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
        <TestResultsSummary />
      </TestResultsHeader>
      <TestResultsProgress />
      <TestResultsContent>
        {suites.map((suite) => {
          const suitePassed = suite.items.filter(
            (item) => item.status === 'done',
          ).length;
          const suiteFailed = suite.items.filter(
            (item) => item.status === 'failed',
          ).length;
          return (
            <TestSuite key={suite.name} defaultOpen>
              <TestSuiteName
                name={suite.name}
                stats={
                  <TestSuiteStats
                    passed={suitePassed}
                    failed={suiteFailed}
                    total={suite.items.length}
                  />
                }
              />
              <TestSuiteContent>
                {suite.items.map((item) => (
                  <Test
                    key={item.name}
                    name={item.name}
                    status={toTestStatus(item.status)}
                    detail={
                      item.status === 'unconfirmed'
                        ? 'No final status'
                        : item.detail
                    }
                  />
                ))}
              </TestSuiteContent>
            </TestSuite>
          );
        })}
      </TestResultsContent>
    </TestResults>
  );
}
