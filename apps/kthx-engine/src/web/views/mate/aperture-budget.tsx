import type { AdminOverview } from './lib/types.ts';

type Settings = AdminOverview['settings'];
export function ApertureBudget({
  settings,
  busy,
  save,
}: {
  settings: Settings;
  busy: boolean;
  save(value: Settings['apertureBudget']): void;
}) {
  const { apertureSpend: s, apertureBudget: b } = settings;
  return (
    <form
      className="space-y-3 rounded-lg border p-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        save(
          data.get('daily')
            ? {
                dailyUsd: Number(data.get('daily')),
                alertPercent: Number(data.get('threshold')),
              }
            : null,
        );
      }}
    >
      <h3 className="font-semibold">
        Aperture · daily USD budget {b ? '' : '(off)'}
      </h3>
      <p>
        Direct and fallback requests only. Blank disables accounting. Reset at
        midnight UTC by request start. Changes keep today’s totals. Estimated
        maximum cost is held before sending; missing usage keeps the hold.
        Unpriced models are blocked while enabled. This is an estimate, not a
        provider billing cap.
      </p>
      {s ? (
        <p>
          {s.day} UTC · ${s.billedUsd} billed · ${s.estimatedUsd} estimated · $
          {s.heldUsd} held
        </p>
      ) : (
        <p>Accounting unavailable</p>
      )}
      {s &&
        b &&
        (s.billedUsd + s.estimatedUsd + s.heldUsd >= b.dailyUsd ||
          s.billedUsd + s.estimatedUsd >=
            (b.dailyUsd * b.alertPercent) / 100) && (
          <p role="alert">
            {s.billedUsd + s.estimatedUsd + s.heldUsd >= b.dailyUsd
              ? 'Budget exhausted or reserved'
              : 'Budget warning threshold reached'}
          </p>
        )}
      <label>
        Daily USD{' '}
        <input
          className="border bg-transparent p-1"
          name="daily"
          type="number"
          min="0.01"
          step="0.01"
          max="1000000"
          defaultValue={b?.dailyUsd}
        />
      </label>{' '}
      <label>
        Warn in logs at %{' '}
        <input
          className="border bg-transparent p-1"
          required
          name="threshold"
          type="number"
          min="1"
          max="99"
          defaultValue={b?.alertPercent ?? 80}
        />
      </label>{' '}
      <button className="rounded border p-2" type="submit" disabled={busy}>
        Save Aperture budget
      </button>
    </form>
  );
}
