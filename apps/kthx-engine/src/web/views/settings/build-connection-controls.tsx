import { ChevronRight, Loader2, RefreshCw, Star } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { TransportFailure } from '../../client.ts';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
import { Badge, type BadgeProps, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent } from '../../ui/card.tsx';
import { Field } from '../../ui/field.tsx';
import { Skeleton, SkeletonRows, SkeletonText } from '../../ui/skeleton.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';

export type ProbeResult<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly message: string };

type CompletedProbe<Value> = ProbeResult<Value> & { readonly at: string };

export interface ProbeState<Value> {
  readonly checking: boolean;
  readonly last?: CompletedProbe<Value>;
}

export function useConnectorChecks<Value>(
  probe: (key: string) => Promise<ProbeResult<Value>>,
) {
  const [states, setStates] = useState(new Map<string, ProbeState<Value>>());
  const inFlight = useRef(new Map<string, Promise<ProbeResult<Value>>>());

  const saveResult = (key: string, result: ProbeResult<Value>) => {
    const last = { ...result, at: new Date().toISOString() };
    setStates((old) => new Map(old).set(key, { checking: false, last }));
  };

  const check = (key: string): Promise<ProbeResult<Value>> => {
    const existing = inFlight.current.get(key);
    if (existing !== undefined) return existing;
    setStates((old) =>
      new Map(old).set(key, { ...old.get(key), checking: true }),
    );
    const pending = Promise.resolve()
      .then(() => probe(key))
      .catch(
        () =>
          ({
            ok: false,
            message: 'The check did not finish. Retry it.',
          }) as const,
      )
      .then((result) => {
        inFlight.current.delete(key);
        saveResult(key, result);
        return result;
      });
    inFlight.current.set(key, pending);
    return pending;
  };

  const clear = (keys: readonly string[]) => {
    setStates((old) => {
      const next = new Map(old);
      for (const key of keys) next.delete(key);
      return next;
    });
  };

  return {
    states,
    check,
    clear,
    saveResult,
    checking: [...states.values()].some((state) => state.checking),
  };
}

export function useConnectorMutation() {
  const locked = useRef(false);
  const [saving, setSaving] = useState(false);
  return {
    saving,
    async run<T>(write: () => Promise<T>) {
      if (locked.current) throw new Error('Another change is in progress.');
      locked.current = true;
      setSaving(true);
      try {
        return await write();
      } finally {
        locked.current = false;
        setSaving(false);
      }
    },
  };
}

export type ConnectorMutation = ReturnType<typeof useConnectorMutation>;

export function refusal(failure: TransportFailure, next: string): string {
  switch (failure.code) {
    case 'UNAUTHENTICATED':
      return 'Sign in again, then retry.';
    case 'FORBIDDEN':
      return 'You don’t have permission to make this change.';
    case 'NOT_FOUND':
      return 'Check that the installation manifest is stored, then retry.';
    default:
      return next;
  }
}

function useScrollTo(focused: boolean) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView?.({ block: 'start' });
  }, [focused]);
  return ref;
}

export function ConnectionSection({
  name,
  mark,
  status,
  tone = 'idle',
  description,
  action,
  focused = false,
  children,
}: {
  readonly name: string;
  readonly mark: ReactNode;
  readonly status: string;
  readonly tone?: BadgeProps['tone'];
  readonly description: string;
  readonly action?: ReactNode;
  readonly focused?: boolean;
  readonly children: ReactNode;
}) {
  const title = useId();
  const section = useScrollTo(focused);
  return (
    <section
      ref={section}
      aria-labelledby={title}
      className="scroll-mt-16 py-6"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {mark}
            <h3 id={title} className="font-semibold">
              {name}
            </h3>
            <Badge tone={tone}>
              <Dot /> {status}
            </Badge>
          </div>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
            {description}
          </p>
        </div>
        {action}
      </div>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  );
}

export function LoadingConnections({ rows }: { readonly rows: number }) {
  return (
    <section
      className="space-y-3 py-6"
      aria-label="Loading connections"
      aria-busy="true"
    >
      <Skeleton className="h-5 w-40" />
      <SkeletonText lines={2} />
      <div className="rounded-md border border-border">
        <SkeletonRows rows={rows} />
      </div>
    </section>
  );
}

export function ConnectionFailure({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function InspectorRow({
  mark,
  name,
  badges,
  status,
  focused = false,
  children,
}: {
  readonly mark: ReactNode;
  readonly name: string;
  readonly badges?: ReactNode;
  readonly status: ReactNode;
  readonly focused?: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(focused);
  const details = useId();
  const heading = useId();
  const row = useScrollTo(focused);
  useEffect(() => {
    if (focused) setOpen(true);
  }, [focused]);

  return (
    <article ref={row} className="scroll-mt-16">
      <button
        id={heading}
        type="button"
        aria-expanded={open}
        aria-controls={details}
        onClick={() => setOpen((current) => !current)}
        className="group flex w-full items-start gap-2 px-4 py-3 text-left outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:items-center"
      >
        <ChevronRight
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90 sm:mt-0"
        />
        {mark}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="break-all font-mono text-sm font-medium">
            {name}
          </span>
          {badges}
          <span className="sm:ml-auto" aria-live="polite">
            {status}
          </span>
        </span>
      </button>
      <div id={details} role="region" aria-labelledby={heading} hidden={!open}>
        {open ? (
          <div className="space-y-4 border-t border-border bg-muted/20 px-4 py-4 sm:pl-10">
            {children}
          </div>
        ) : null}
      </div>
    </article>
  );
}

export function PreferenceBadge({
  children,
}: {
  readonly children: ReactNode;
}) {
  return (
    <Badge tone="accent">
      <Star aria-hidden="true" /> {children}
    </Badge>
  );
}

export function ProbeBadge({
  state,
  label,
  tone = 'idle',
}: {
  readonly state?: ProbeState<unknown>;
  readonly label: string;
  readonly tone?: BadgeProps['tone'];
}) {
  return state?.checking ? (
    <Badge tone="idle">
      <Loader2 aria-hidden="true" className="motion-safe:animate-spin" />{' '}
      Checking…
    </Badge>
  ) : (
    <Badge tone={tone}>
      <Dot /> {label}
    </Badge>
  );
}

export function LastChecked({
  state,
}: {
  readonly state?: ProbeState<unknown>;
}) {
  return state?.last ? (
    <Timestamp at={state.last.at} localTitle />
  ) : (
    'Not checked in this session'
  );
}

export function InspectorFact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 wrap-anywhere text-sm">{children}</dd>
    </div>
  );
}

export function Recheck({
  checking,
  disabled,
  onCheck,
}: {
  readonly checking?: boolean;
  readonly disabled?: boolean;
  readonly onCheck: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled || checking}
      onClick={onCheck}
    >
      <RefreshCw
        aria-hidden="true"
        className={checking ? 'motion-safe:animate-spin' : undefined}
      />
      {checking ? 'Checking…' : 'Recheck'}
    </Button>
  );
}

export function ConfirmConnectionChange({
  label,
  children,
  disabled,
  busy,
  confirm,
  cancel,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  readonly confirm: () => void;
  readonly cancel: () => void;
}) {
  return (
    <div className="space-y-2 rounded-md border border-border bg-card p-3">
      <p className="text-sm" role="status">
        {children}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={disabled || busy}
          onClick={confirm}
        >
          {busy ? 'Saving…' : label}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={cancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function AddConnection({
  label,
  placeholder,
  hint,
  verifiedHint,
  checkLabel,
  addLabel,
  disabled,
  validate,
  onCheck,
  onAdd,
  onCancel,
}: {
  readonly label: string;
  readonly placeholder: string;
  readonly hint: string;
  readonly verifiedHint: string;
  readonly checkLabel: string;
  readonly addLabel: string;
  readonly disabled: boolean;
  readonly validate: (key: string) => string | null;
  readonly onCheck: (key: string) => Promise<ProbeResult<unknown>>;
  readonly onAdd: (key: string) => Promise<string | null>;
  readonly onCancel: () => void;
}) {
  const field = useId();
  const [input, setInput] = useState('');
  const [verified, setVerified] = useState<string | null>(null);
  const [stage, setStage] = useState<'checking' | 'saving' | null>(null);
  const [issue, setIssue] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const value = input.trim();
  const ready = verified !== null && verified === value;

  async function submit() {
    if (stage || disabled) return;
    const invalid = validate(value);
    setIssue(invalid);
    setError(null);
    if (invalid) return;
    setStage(ready ? 'saving' : 'checking');
    try {
      if (ready) {
        const failure = await onAdd(value);
        if (failure) {
          setError(failure);
          setVerified(null);
        }
      } else {
        const result = await onCheck(value);
        if (result.ok) setVerified(value);
        else setError(result.message);
      }
    } catch {
      setVerified(null);
      setError('The request did not finish. Refresh the list before retrying.');
    } finally {
      setStage(null);
    }
  }

  return (
    <Card>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Field
            name={field}
            label={label}
            value={input}
            placeholder={placeholder}
            autoCapitalize="none"
            spellCheck={false}
            disabled={stage !== null}
            onChange={(event) => {
              setInput(event.target.value);
              setIssue(null);
              setError(null);
              setVerified(null);
            }}
            issue={issue}
            hint={hint}
          />
          {ready ? (
            <p role="status" className="text-sm text-muted-foreground">
              {verifiedHint}
            </p>
          ) : null}
          {error ? <ConnectionFailure>{error}</ConnectionFailure> : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={disabled || stage !== null || !value}
            >
              {stage === 'checking'
                ? 'Checking…'
                : stage === 'saving'
                  ? 'Saving…'
                  : ready
                    ? addLabel
                    : checkLabel}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={stage !== null}
              onClick={onCancel}
            >
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
