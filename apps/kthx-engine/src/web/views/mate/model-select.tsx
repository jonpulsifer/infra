import type { ModelControl } from './lib/types.ts';
export function ModelSelect({
  label,
  model,
  autoLabel,
  allowOff,
  disabled,
  onChange,
}: {
  label: string;
  model: ModelControl;
  autoLabel: string;
  allowOff?: boolean;
  disabled: boolean;
  onChange(value: string | null): void;
}) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <select
        className="w-full max-w-md rounded-sm border border-input bg-background p-2"
        disabled={disabled}
        value={model.selected ?? ''}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">{autoLabel}</option>
        {allowOff && <option value="off">Off</option>}
        {model.selected &&
          model.selected !== 'off' &&
          !model.choices.includes(model.selected) && (
            <option value={model.selected} disabled>
              {model.selected} (unavailable)
            </option>
          )}
        {model.choices.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <span className="font-mono text-xs text-muted-foreground">
        {model.effective.join(' → ') ||
          (model.selected === 'off' ? 'Off' : 'No model available')}
      </span>
    </label>
  );
}
