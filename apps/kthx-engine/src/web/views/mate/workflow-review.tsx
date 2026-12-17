import { Button } from '../../ui/button.tsx';
import { workflowRequest } from './lib/workflow-console.ts';

export type DependencyReview = {
  candidateDigest: string;
  sourceSha: string;
  candidate: {
    repository: string;
    package: string;
    from: string;
    to: string;
    evidence: Record<string, string | null>;
  };
  keep: 'stdlib' | 'subtraction' | null;
  security: boolean;
  attest: boolean;
  decisions: {
    actor: string;
    at: string;
    decision: {
      kind: string;
      reason: string;
      finding?: string;
      report?: string;
    };
    binding: { number: number; headSha: string; botUserId: number } | null;
  }[];
};

export function WorkflowReview({
  review,
  id,
  busy,
  act,
  refresh,
}: {
  review: DependencyReview;
  id: string;
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  refresh: () => Promise<void>;
}) {
  const { candidate, candidateDigest } = review;
  const submit = (kind: string, form: HTMLFormElement) => {
    const data = new FormData(form);
    void act(async () => {
      const decision = { kind, candidateDigest, reason: data.get('reason') };
      const extra =
        kind === 'SECURITY_REVIEW'
          ? { report: data.get('report'), finding: data.get('finding') }
          : kind === 'TRUSTED_PR'
            ? {
                number: Number(data.get('number')),
                headSha: data.get('headSha'),
                checks: String(data.get('checks'))
                  .trim()
                  .split(/\r?\n/)
                  .map((line) => {
                    const separator = line.indexOf(':');
                    return {
                      appId: Number(line.slice(0, separator)),
                      name: line.slice(separator + 1).trim(),
                    };
                  }),
                attested: data.has('attested'),
              }
            : {};
      await workflowRequest(
        `/runs/${encodeURIComponent(id)}/dependency-decisions`,
        { ...decision, ...extra },
      );
      await refresh();
    });
  };
  const rationale = (
    <label>
      Rationale <textarea name="reason" required maxLength={2000} />
    </label>
  );
  return (
    <section className="space-y-3" aria-label="Dependency operator decisions">
      <h3>Dependency operator decisions</h3>
      <p>
        {candidate.repository} · {candidate.package} {candidate.from} →{' '}
        {candidate.to}
      </p>
      <p>
        These decisions are report-only. They do not change GitHub or override
        hard policy blocks.
      </p>
      <details>
        <summary>Pinned candidate evidence</summary>
        <pre className="overflow-auto">
          {JSON.stringify(
            {
              candidateDigest,
              sourceSha: review.sourceSha,
              ...candidate.evidence,
            },
            null,
            2,
          )}
        </pre>
      </details>
      {review.keep && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit('KEEP_DEPENDENCY', event.currentTarget);
          }}
        >
          <p>
            Retain the dependency instead of{' '}
            {review.keep === 'stdlib'
              ? 'replacing it with the standard library'
              : 'removing it'}
            .
          </p>
          {rationale}
          <Button type="submit" disabled={busy}>
            Keep dependency
          </Button>
        </form>
      )}
      {review.security && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit('SECURITY_REVIEW', event.currentTarget);
          }}
        >
          <label>
            Security finding{' '}
            <select name="finding" defaultValue="escalate">
              <option value="escalate">Escalate to human review</option>
              <option value="cleared">
                Clear this advisory evidence for quarantine
              </option>
            </select>
          </label>
          <label>
            Review report SHA-256{' '}
            <input name="report" required pattern="[0-9a-f]{64}" />
          </label>
          {rationale}
          <Button type="submit" disabled={busy}>
            Record security review
          </Button>
        </form>
      )}
      {review.attest && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit('TRUSTED_PR', event.currentTarget);
          }}
        >
          <label>
            Pull request number{' '}
            <input type="number" min={1} name="number" required />
          </label>
          <label>
            Expected PR head SHA{' '}
            <input name="headSha" required pattern="[0-9a-f]{40}" />
          </label>
          <label>
            Required checks (one app ID:check name per line){' '}
            <textarea name="checks" required />
          </label>
          <label>
            <input type="checkbox" name="attested" required /> I attest that
            this exact PR head belongs to this dependency proposal for the
            pinned candidate. Verification compares the dependency at the pinned
            source and head and confirms the check identities.
          </label>
          {rationale}
          <Button type="submit" disabled={busy}>
            Verify and attest PR
          </Button>
        </form>
      )}
      <h4>Decision history</h4>
      {review.decisions.length === 0 ? (
        <p>No decisions recorded.</p>
      ) : (
        <ul>
          {review.decisions.map(({ actor, at, decision, binding }) => (
            <li key={decision.kind}>
              <strong>{decision.kind}</strong> · {actor} ·{' '}
              <time dateTime={at}>{new Date(at).toLocaleString()}</time>
              <p>{decision.reason}</p>
              {decision.finding && (
                <p>
                  {decision.finding} · report <code>{decision.report}</code>
                </p>
              )}
              {binding && (
                <p>
                  PR #{binding.number} · GitHub user {binding.botUserId} · head{' '}
                  <code>{binding.headSha}</code>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
