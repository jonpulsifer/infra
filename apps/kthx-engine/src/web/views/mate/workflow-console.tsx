import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { useSessionSnapshot } from './lib/sessions-store.ts';
import {
  type WorkflowCatalogue,
  type WorkflowDetail,
  type WorkflowRun,
  type WorkflowVersion,
  workflowRequest,
} from './lib/workflow-console.ts';
import { WorkflowObservation } from './workflow-observation.tsx';
import {
  type WorkflowAttempt,
  WorkflowTrace,
  type WorkflowTraceEvent,
} from './workflow-trace.tsx';

type TraceDetail = WorkflowDetail & {
  trace?: WorkflowTraceEvent[];
  attempts: WorkflowAttempt[];
};

import { type DependencyReview, WorkflowReview } from './workflow-review.tsx';
import { WorkflowSchedules } from './workflow-schedules.tsx';

export function WorkflowConsole({ admin }: { admin: boolean }) {
  const { me, web } = useSessionSnapshot();
  return (
    <Page width="reading">
      <PageHeader title="Workflows" />
      {!admin || (me && !me.person.superAdmin) || web === 'refused' ? (
        <p>Only Crew superadmins can access workflows.</p>
      ) : me?.person.superAdmin ? (
        <Console />
      ) : (
        <p role="status">
          {web === 'failed'
            ? 'Could not verify Crew access. Refresh to try again.'
            : 'Checking Crew access…'}
        </p>
      )}
    </Page>
  );
}

function Console() {
  const [catalogue, setCatalogue] = useState<WorkflowCatalogue>();
  const [error, setError] = useState('');
  const [yaml, setYaml] = useState('');
  const [result, setResult] = useState<WorkflowVersion>();
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<
    (TraceDetail & { dependencyReview?: DependencyReview | null }) | null
  >(null);
  const [launch, setLaunch] = useState<{
    name: string;
    version: number;
    inputSchema: unknown;
  }>();
  const [signalOutput, setSignalOutput] = useState('');
  const pendingSignal = useRef<{ signature: string; key: string } | null>(null);
  const [input, setInput] = useState('{"text":""}');
  const pendingGeneric = useRef<{ signature: string; key: string } | null>(
    null,
  );
  const [pkg, setPackage] = useState('');
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false);
  const pendingLaunch = useRef<{ signature: string; key: string } | null>(null);
  const explain = (cause: unknown) =>
    cause instanceof Error ? cause.message : 'Workflow request failed.';

  useEffect(() => {
    const abort = new AbortController();
    void workflowRequest<WorkflowCatalogue>('', undefined, abort.signal).then(
      setCatalogue,
      (cause: unknown) => {
        if (!abort.signal.aborted) setError(explain(cause));
      },
    );
    return () => abort.abort();
  }, []);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  }

  async function inspect(id: string) {
    setDetail(null);
    setSelected(id);
    setDetail(await workflowRequest(`/runs/${encodeURIComponent(id)}`));
  }

  return (
    <div className="flex flex-col gap-6">
      {error && <p role="alert">{error}</p>}
      {!catalogue ? (
        <Button
          disabled={busy}
          onClick={() => act(async () => setCatalogue(await workflowRequest()))}
        >
          Reload workflows
        </Button>
      ) : (
        <>
          <WorkflowSchedules catalogue={catalogue} />
          <section className="flex flex-col gap-2">
            <h2>Definitions</h2>
            <p>
              Validate or publish a versioned YAML definition. Publishing does
              not execute it. Agents require server approval for the exact
              version digest.
            </p>
            <details>
              <summary>Start from a registered handler</summary>
              {catalogue.starters?.map(
                ({ handler, kind, input, output, yaml: starter }) => (
                  <div
                    key={handler}
                    className="flex flex-wrap items-center gap-2 py-1"
                  >
                    <Button
                      disabled={busy || !!yaml.trim()}
                      onClick={() => {
                        setYaml(starter);
                        setResult(undefined);
                      }}
                    >
                      Use {handler}
                    </Button>
                    <span>
                      {kind} · {input} → {output}
                    </span>
                  </div>
                ),
              )}
              {yaml.trim() && <p>Clear the editor to load a starter.</p>}
            </details>
            <p className="text-sm">
              Agent steps can read shared workflow memory by definition name,
              never personal memory.
            </p>
            <label htmlFor="workflow-yaml">Workflow YAML</label>
            <textarea
              id="workflow-yaml"
              rows={12}
              className="w-full rounded border bg-transparent p-2 font-mono"
              maxLength={262144}
              value={yaml}
              onChange={(event) => {
                setYaml(event.target.value);
                setResult(undefined);
              }}
              disabled={busy}
            />
            <div className="flex gap-2">
              <Button
                disabled={busy || !yaml.trim()}
                onClick={() =>
                  act(async () =>
                    setResult(await workflowRequest('/validate', { yaml })),
                  )
                }
              >
                Validate
              </Button>
              <Button
                disabled={busy || !yaml.trim()}
                onClick={() =>
                  act(async () => {
                    setResult(await workflowRequest('/versions', { yaml }));
                    setCatalogue(await workflowRequest());
                  })
                }
              >
                Publish version
              </Button>
            </div>
            {result && (
              <p role="status">
                {result.name} v{result.version} ·{' '}
                <code className="break-all">{result.digest}</code>
              </p>
            )}
            <ul>
              {catalogue.versions.map(({ name, version, digest, runnable }) => (
                <li
                  key={`${name}@${version}`}
                  className="flex flex-wrap items-center gap-2"
                >
                  <span>
                    {name} v{version} · <code>{digest.slice(0, 12)}</code>
                  </span>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const exported = await workflowRequest<{
                          yaml: string;
                        }>(`/versions/${encodeURIComponent(name)}/${version}`);
                        setYaml(exported.yaml);
                        setResult(undefined);
                      })
                    }
                  >
                    Load YAML
                  </Button>
                  {runnable && (
                    <Button
                      disabled={busy}
                      onClick={() =>
                        act(async () => {
                          const { inputSchema } = await workflowRequest<{
                            inputSchema: unknown;
                          }>(
                            `/versions/${encodeURIComponent(name)}/${version}`,
                          );
                          setLaunch({ name, version, inputSchema });
                        })
                      }
                    >
                      Set up run
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {launch && (
            <section className="flex flex-col gap-2">
              <h2>
                Run {launch.name} v{launch.version}
              </h2>
              <details>
                <summary>Entry input schema</summary>
                <pre className="overflow-auto">
                  {JSON.stringify(launch.inputSchema, null, 2)}
                </pre>
              </details>
              <label htmlFor="workflow-input">Input JSON</label>
              <textarea
                id="workflow-input"
                value={input}
                disabled={busy}
                rows={5}
                maxLength={262144}
                className="w-full rounded border bg-transparent p-2 font-mono"
                onChange={(event) => setInput(event.target.value)}
              />
              <div>
                <Button
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      let value: unknown;
                      try {
                        value = JSON.parse(input);
                      } catch {
                        throw new Error('Enter valid input JSON.');
                      }
                      const signature = JSON.stringify([
                        launch.name,
                        launch.version,
                        value,
                      ]);
                      if (pendingGeneric.current?.signature !== signature)
                        pendingGeneric.current = {
                          signature,
                          key: crypto.randomUUID(),
                        };
                      const run = await workflowRequest<WorkflowRun>('/runs', {
                        name: launch.name,
                        version: launch.version,
                        input: value,
                        requestKey: pendingGeneric.current.key,
                      });
                      pendingGeneric.current = null;
                      setLaunch(undefined);
                      await inspect(run.id);
                      setCatalogue(await workflowRequest());
                    })
                  }
                >
                  Run published version
                </Button>
              </div>
            </section>
          )}
          <section className="flex flex-col gap-2">
            <h2>Dependency maintenance</h2>
            <p>
              Shadow report only. It does not change repositories or open pull
              requests.
            </p>
            {catalogue.repository && (
              <p>
                Repository: <code>{catalogue.repository}</code>
              </p>
            )}
            <p>
              Reads the default branch at one commit. Supply a direct npm
              dependency and a proposed release; unverified signals require
              human review.
            </p>
            <label htmlFor="workflow-package">Package</label>
            <input
              id="workflow-package"
              className="rounded border bg-transparent p-2"
              maxLength={214}
              value={pkg}
              onChange={(event) => setPackage(event.target.value)}
              disabled={busy || !catalogue.dependencyReportAvailable}
            />
            <label htmlFor="workflow-to">
              Proposed exact release (for example, 2.1.0)
            </label>
            <input
              id="workflow-to"
              className="rounded border bg-transparent p-2"
              maxLength={64}
              value={version}
              onChange={(event) => setVersion(event.target.value)}
              disabled={busy || !catalogue.dependencyReportAvailable}
            />
            <div>
              <Button
                disabled={
                  busy ||
                  !pkg.trim() ||
                  !version.trim() ||
                  !catalogue.dependencyReportAvailable
                }
                onClick={() =>
                  act(async () => {
                    const signature = JSON.stringify([
                      catalogue.repository,
                      pkg.trim(),
                      version.trim(),
                    ]);
                    if (pendingLaunch.current?.signature !== signature) {
                      pendingLaunch.current = {
                        signature,
                        key: crypto.randomUUID(),
                      };
                    }
                    const run = await workflowRequest<WorkflowRun>(
                      '/dependency-report',
                      {
                        repository: catalogue.repository,
                        package: pkg.trim(),
                        to: version.trim(),
                        requestKey: pendingLaunch.current.key,
                      },
                    );
                    pendingLaunch.current = null;
                    await inspect(run.id);
                    setCatalogue(await workflowRequest());
                  })
                }
              >
                Run shadow report
              </Button>
            </div>
            {!catalogue.dependencyReportAvailable && (
              <p>Reporting is not configured.</p>
            )}
          </section>
          <section className="flex flex-col gap-2">
            <h2>Run history</h2>
            <div>
              <Button
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    setCatalogue(await workflowRequest());
                    if (selected) await inspect(selected);
                  })
                }
              >
                Refresh runs
              </Button>
            </div>
            {!catalogue.runs.length && <p>No runs yet.</p>}
            <ul>
              {catalogue.runs.map((run) => (
                <li key={run.id}>
                  <Button
                    disabled={busy}
                    aria-pressed={selected === run.id}
                    onClick={() => act(() => inspect(run.id))}
                  >
                    {run.package
                      ? `${run.package} → ${run.target}`
                      : `${run.name} v${run.version}`}{' '}
                    · {run.startedAt?.slice(0, 10)} · {run.status} ·{' '}
                    {run.id.slice(0, 8)}
                  </Button>
                </li>
              ))}
            </ul>
            {detail && <WorkflowObservation detail={detail} />}
            {detail?.dependencyReview && (
              <WorkflowReview
                key={detail.run.id}
                id={detail.run.id}
                review={detail.dependencyReview}
                busy={busy}
                act={act}
                refresh={() => inspect(detail.run.id)}
              />
            )}
            {detail?.acknowledgmentAvailable && (
              <Button
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await workflowRequest(
                      `/runs/${encodeURIComponent(selected)}/acknowledge`,
                      { requestKey: crypto.randomUUID() },
                    );
                    await inspect(selected);
                    setCatalogue(await workflowRequest());
                  })
                }
              >
                Acknowledge findings (shadow only)
              </Button>
            )}
            {detail?.humanSignal && (
              <div className="flex flex-col gap-2">
                <label htmlFor="workflow-signal">
                  Human response JSON ({detail.humanSignal.node})
                </label>
                <details>
                  <summary>Human response schema</summary>
                  <pre className="overflow-auto">
                    {JSON.stringify(detail.humanSignal.schema, null, 2)}
                  </pre>
                </details>
                <textarea
                  id="workflow-signal"
                  value={signalOutput}
                  disabled={busy}
                  rows={5}
                  maxLength={262144}
                  className="w-full rounded border bg-transparent p-2 font-mono"
                  onChange={(event) => setSignalOutput(event.target.value)}
                />
                <div>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      act(async () => {
                        const node = detail.humanSignal?.node;
                        if (!node) return;
                        let output: unknown;
                        try {
                          output = JSON.parse(signalOutput);
                        } catch {
                          throw new Error('Enter valid response JSON.');
                        }
                        const signature = JSON.stringify([
                          selected,
                          node,
                          output,
                        ]);
                        if (pendingSignal.current?.signature !== signature)
                          pendingSignal.current = {
                            signature,
                            key: crypto.randomUUID(),
                          };
                        await workflowRequest(
                          `/runs/${encodeURIComponent(selected)}/signal`,
                          {
                            node,
                            output,
                            requestKey: pendingSignal.current.key,
                          },
                        );
                        pendingSignal.current = null;
                        setSignalOutput('');
                        await inspect(selected);
                        setCatalogue(await workflowRequest());
                      })
                    }
                  >
                    Submit response
                  </Button>
                </div>
              </div>
            )}
            {detail !== null && (
              <WorkflowTrace
                trace={detail.trace ?? []}
                attempts={detail.attempts}
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}
