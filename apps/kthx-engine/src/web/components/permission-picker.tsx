import { useEffect, useState } from 'react';
import { command } from '../client.ts';
import {
  OptionSelector,
  type SelectorOption,
} from '../ui/ai-elements/model-selector.tsx';
import { Button } from '../ui/button.tsx';
import { api } from '../views/mate/lib/api.ts';

export async function resources() {
  const apps: string[] = [];
  const sites: string[] = [];
  let after: string | undefined;
  do {
    const page = await command('listAppRows', {
      limit: 200,
      ...(after ? { after } : {}),
    });
    if (!page.ok) throw Error(page.failure.message);
    for (const row of page.value.rows) {
      if (row.kind === 'site') sites.push(row.site.name);
      else apps.push(row.app.name);
    }
    if (page.value.sites.state === 'unreadable')
      return { apps, sites, error: 'Sites unavailable' };
    after = page.value.next ?? undefined;
  } while (after);
  return { apps, sites, error: '' };
}
export async function repositories() {
  const { repositories } = await api.githubRepositories();
  return repositories.map((r) => ({
    value: r.fullName,
    label: r.fullName,
    meta: r.private ? 'Private' : 'Public',
  }));
}
export function useChoices<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    load().then(
      (result) => {
        if (live) setData(result);
      },
      () => {
        if (live) setError('Could not load choices.');
      },
    );
    return () => {
      live = false;
    };
  }, [load]);
  return { data, error };
}
export function ScopePicker({
  label,
  options,
  value,
  onChange,
  disabled,
  allowNone = false,
}: {
  label: string;
  options: readonly string[];
  value: readonly string[] | null;
  onChange: (next: string[] | null) => void;
  disabled: boolean;
  allowNone?: boolean;
}) {
  const choices: SelectorOption[] = [...new Set(options)]
    .sort()
    .filter((v) => !value?.includes(v))
    .map((v) => ({ value: v, label: v }));
  return (
    <div className="grid min-w-0 content-start gap-1.5 text-xs">
      <span className="font-medium">Allowed {label}</span>
      <OptionSelector
        searchable
        fullWidth
        label={`Add ${label}`}
        value=""
        placeholder={
          value === null
            ? `All ${label} in scope`
            : value.length
              ? 'Add another…'
              : `No ${label}`
        }
        disabled={disabled}
        options={choices}
        onValueChange={(v) => onChange([...(value ?? []), v])}
      />
      <div className="flex flex-wrap gap-1">
        {value?.map((v) => (
          <Button
            type="button"
            className="max-w-full"
            size="sm"
            variant="outline"
            key={v}
            aria-label={`Remove ${v}`}
            disabled={disabled || (!allowNone && value.length === 1)}
            onClick={() => onChange(value.filter((item) => item !== v))}
          >
            <span className="truncate">{v}</span> ×
          </Button>
        ))}
        {value !== null && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            Allow all {label} in scope
          </Button>
        )}
        {allowNone && value?.length !== 0 && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange([])}
          >
            No {label}
          </Button>
        )}
      </div>
    </div>
  );
}
