import { useEffect, useId, useRef, useState } from 'react';
import { z } from 'zod';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Textarea } from '../../ui/textarea.tsx';
import { ApiError, api } from './lib/api.ts';
import type { AgentDefinition, PromptSection } from './lib/types.ts';

const MAX_JSON = 8_192;
const MAX_CASES = 12;
const evalCase = z.strictObject({
  name: z
    .string()
    .max(48)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  channel: z.enum(['web', 'discord', 'slack']),
  requester: z.enum(['mock', 'none']),
  expect: z.enum(['same', 'different']),
});
const suiteSchema = z.strictObject({
  version: z.literal(1),
  cases: z.array(evalCase).min(1).max(MAX_CASES),
});
type EvalCase = z.infer<typeof evalCase>;
type Suite = z.infer<typeof suiteSchema>;

const starter: Suite = {
  version: 1,
  cases: [
    { name: 'web-chat', channel: 'web', requester: 'mock', expect: 'same' },
    {
      name: 'discord-chat',
      channel: 'discord',
      requester: 'mock',
      expect: 'same',
    },
    { name: 'slack-chat', channel: 'slack', requester: 'mock', expect: 'same' },
    { name: 'background', channel: 'web', requester: 'none', expect: 'same' },
  ],
};

export function parseEvalSuite(json: string): Suite {
  if (
    json.length > MAX_JSON ||
    new TextEncoder().encode(json).length > MAX_JSON
  ) {
    throw new Error('Use a JSON suite no larger than 8 KiB.');
  }
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error('Invalid JSON. Export the current suite for an example.');
  }
  const parsed = suiteSchema.safeParse(value);
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path.join('.');
    throw new Error(
      `Check ${path || 'the suite'}: use version 1 and 1–12 cases with only name, channel, requester and expect. Names must be lowercase slugs (max 48 characters); use web/discord/slack, mock/none and same/different.`,
    );
  }
  if (
    new Set(parsed.data.cases.map(({ name }) => name)).size !==
    parsed.data.cases.length
  ) {
    throw new Error('Give each case a unique name.');
  }
  return parsed.data;
}

export function serializeEvalSuite(suite: Suite): string {
  return JSON.stringify(
    {
      version: 1,
      cases: suite.cases.map(({ name, channel, requester, expect }) => ({
        name,
        channel,
        requester,
        expect,
      })),
    },
    null,
    2,
  );
}

const sectionsSchema = z.array(
  z.object({
    tier: z.number().int(),
    title: z.string(),
    source: z.string(),
    text: z.string(),
  }),
);

function firstDifference(
  live: PromptSection[],
  draft: PromptSection[],
): number {
  for (let i = 0; i < Math.max(live.length, draft.length); i++) {
    const before = live[i];
    const after = draft[i];
    if (
      !before ||
      !after ||
      before.tier !== after.tier ||
      before.title !== after.title ||
      before.source !== after.source ||
      before.text !== after.text
    )
      return i + 1;
  }
  return 0;
}

function previewError(error: unknown, side: 'Live' | 'Draft'): string {
  const status = error instanceof ApiError ? error.status : null;
  if (status === 400 || status === 422)
    return `${side} definition was rejected. Check its agent settings and retry.`;
  if (status === 401 || status === 403)
    return `${side} preview was denied. Check your sign-in and operator access.`;
  if (status === 404)
    return `${side} agent was not found. Refresh the agent catalogue before retrying.`;
  return `${side} preview could not be loaded. Check that Mate is reachable and retry.`;
}

type Result =
  | { kind: 'error'; messages: string[] }
  | {
      kind: 'pass' | 'fail';
      firstChange: number;
      liveCount: number;
      draftCount: number;
    };

export async function runEvalCase(
  id: string,
  live: AgentDefinition,
  draft: AgentDefinition,
  entry: EvalCase,
  preview = api.previewAgent,
): Promise<Result> {
  const requester = entry.requester === 'mock' ? 'Eval requester' : null;
  async function read(side: 'Live' | 'Draft', definition: AgentDefinition) {
    try {
      const parsed = sectionsSchema.safeParse(
        await preview(id, definition, entry.channel, requester),
      );
      return parsed.success
        ? { sections: parsed.data }
        : {
            message: `${side} preview returned an unexpected response. Retry after checking the preview service.`,
          };
    } catch (error) {
      return { message: previewError(error, side) };
    }
  }
  const [before, after] = await Promise.all([
    read('Live', live),
    read('Draft', draft),
  ]);
  if (!before.sections || !after.sections) {
    return {
      kind: 'error',
      messages: [before.message, after.message].filter(
        (message): message is string => message !== undefined,
      ),
    };
  }
  const firstChange = firstDifference(before.sections, after.sections);
  return {
    kind: (firstChange === 0) === (entry.expect === 'same') ? 'pass' : 'fail',
    firstChange,
    liveCount: before.sections.length,
    draftCount: after.sections.length,
  };
}

export function AgentEvals({
  id,
  draft,
  live,
}: {
  id: string;
  draft: AgentDefinition;
  live?: AgentDefinition;
}) {
  const [{ suite, revision }, setSuite] = useState({
    suite: starter,
    revision: 0,
  });
  const importId = useId();
  const [input, setInput] = useState('');
  const [error, setError] = useState('');

  function replaceCases(cases: EvalCase[]) {
    setSuite((previous) => ({
      suite: { version: 1, cases },
      revision: previous.revision + 1,
    }));
  }
  function importSuite() {
    try {
      const next = parseEvalSuite(input);
      setSuite(({ revision }) => ({ suite: next, revision: revision + 1 }));
      setInput('');
      setError('');
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not import the suite.',
      );
    }
  }

  function exportSuite() {
    const url = URL.createObjectURL(
      new Blob([serializeEvalSuite(suite)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'agent-evals.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  return (
    <section
      aria-label="Agent evals"
      className="space-y-4 rounded-lg border bg-card p-4 text-sm"
    >
      <header className="space-y-1">
        <h3 className="font-semibold">Live vs. draft</h3>
        <p className="max-w-2xl text-xs text-muted-foreground">
          Compare assembled prompt sections, including order and text. “Live” is
          the saved definition supplied to this tab. Both previews use current
          shared context and operator access. No model or agent tools run; a
          match does not verify behavior or permissions.
        </p>
      </header>
      <details className="space-y-3 border-y py-3">
        <summary className="cursor-pointer font-medium">Edit cases</summary>
        <p className="text-xs text-muted-foreground">
          Choose where the agent runs and whether the draft should change the
          assembled instructions. Editing resets results. Export to keep these
          cases.
        </p>
        {suite.cases.map((entry, index) => (
          <fieldset
            key={entry.name}
            className="flex flex-wrap items-end gap-2 text-xs"
          >
            <legend className="pb-1 font-medium break-all">{entry.name}</legend>
            {(['channel', 'requester', 'expect'] as const).map((field) => (
              <label className="grid gap-1" key={field}>
                {field === 'expect'
                  ? 'Expected sections'
                  : field === 'requester'
                    ? 'Requester'
                    : 'Channel'}
                <select
                  className="rounded-md border bg-background p-2"
                  value={entry[field]}
                  onChange={(e) =>
                    replaceCases(
                      suite.cases.map((item) =>
                        item === entry
                          ? { ...item, [field]: e.target.value }
                          : item,
                      ),
                    )
                  }
                >
                  {evalCase.shape[field].options.map((option) => (
                    <option value={option} key={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={suite.cases.length === 1}
              onClick={() =>
                replaceCases(suite.cases.filter((_, i) => i !== index))
              }
            >
              Remove
            </Button>
          </fieldset>
        ))}
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={suite.cases.length >= MAX_CASES}
          onClick={() => {
            let n = 1;
            while (suite.cases.some((c) => c.name === `case-${n}`)) n++;
            replaceCases([
              ...suite.cases,
              {
                name: `case-${n}`,
                channel: 'web',
                requester: 'mock',
                expect: 'same',
              },
            ]);
          }}
        >
          Add case
        </Button>
      </details>
      <Comparison
        key={JSON.stringify([id, live, draft, revision])}
        id={id}
        live={live}
        draft={draft}
        suite={suite}
      />
      <details className="space-y-3 border-t pt-3">
        <summary className="cursor-pointer rounded-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
          Import / export suite
        </summary>
        <p className="text-xs text-muted-foreground">
          Export saves case settings only, never prompts or results. Suites are
          not stored here. To customize cases, edit the exported JSON and paste
          it below.
        </p>
        <label htmlFor={importId} className="grid gap-1 text-xs font-medium">
          Suite JSON (up to 8 KiB)
          <Textarea
            id={importId}
            rows={3}
            className="font-mono"
            autoComplete="off"
            spellCheck={false}
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setError('');
            }}
          />
        </label>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={importSuite}
            disabled={!input.trim()}
          >
            Import JSON
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={exportSuite}
          >
            Export JSON
          </Button>
        </div>
      </details>
    </section>
  );
}

function Comparison({
  id,
  live,
  draft,
  suite,
}: {
  id: string;
  live: AgentDefinition | undefined;
  draft: AgentDefinition;
  suite: Suite;
}) {
  const [results, setResults] = useState<Result[]>([]);
  const [running, setRunning] = useState(false);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []);

  async function compare() {
    if (!live || run.current) return;
    const controller = new AbortController();
    run.current = controller;
    setResults([]);
    setRunning(true);
    for (const entry of suite.cases) {
      const result = await runEvalCase(id, live, draft, entry);
      if (controller.signal.aborted) return;
      setResults((previous) => [...previous, result]);
    }
    run.current = null;
    setRunning(false);
  }

  const passed = results.filter((result) => result.kind === 'pass').length;
  const failed = results.filter((result) => result.kind === 'fail').length;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          onClick={compare}
          disabled={!live || running}
        >
          Run suite
        </Button>
        <p role="status" className="text-xs text-muted-foreground">
          {!live
            ? 'Save the agent to establish a live baseline.'
            : running
              ? `Running: ${results.length} of ${suite.cases.length} complete`
              : results.length
                ? `${passed} passed · ${failed} failed · ${results.length - passed - failed} errors`
                : `${suite.cases.length} cases ready`}
        </p>
      </div>
      <ul className="divide-y rounded-md border" aria-label="Suite cases">
        {suite.cases.map((entry, index) => {
          const result = results[index];
          return (
            <li key={entry.name} className="grid gap-1 px-3 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium [overflow-wrap:anywhere]">
                  {entry.name}
                </span>
                {result && (
                  <Badge
                    variant={
                      result.kind === 'pass' ? 'secondary' : 'destructive'
                    }
                  >
                    {result.kind === 'pass'
                      ? 'Pass'
                      : result.kind === 'fail'
                        ? 'Fail'
                        : 'Error'}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {entry.channel} ·{' '}
                {entry.requester === 'mock' ? 'Mock requester' : 'No requester'}{' '}
                · Expect {entry.expect === 'same' ? 'a match' : 'a difference'}
              </p>
              {result?.kind === 'error' ? (
                <p className="text-xs text-destructive">
                  {result.messages.join(' ')}
                </p>
              ) : (
                result && (
                  <p className="text-xs">
                    {result.firstChange
                      ? `First difference at section ${result.firstChange}.`
                      : 'Sections match exactly.'}{' '}
                    Live: {result.liveCount} · Draft: {result.draftCount}
                  </p>
                )
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
