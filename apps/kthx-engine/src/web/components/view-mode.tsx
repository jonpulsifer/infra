import { Columns2, LayoutGrid, List } from 'lucide-react';
import { Button } from '../ui/button.tsx';

export function ViewMode({
  alternative,
  active,
  onChange,
}: {
  readonly alternative: 'Grid' | 'Split';
  readonly active: boolean;
  readonly onChange: (value: boolean) => void;
}) {
  const Icon = alternative === 'Grid' ? LayoutGrid : Columns2;
  return (
    <div
      role="group"
      aria-label="View mode"
      className="flex gap-0.5 rounded-lg border bg-card p-0.5"
    >
      <Button
        type="button"
        size="icon-sm"
        variant={active ? 'ghost' : 'secondary'}
        aria-label="List view"
        aria-pressed={!active}
        onClick={() => onChange(false)}
      >
        <List aria-hidden="true" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant={active ? 'secondary' : 'ghost'}
        aria-label={`${alternative} view`}
        aria-pressed={active}
        onClick={() => onChange(true)}
      >
        <Icon aria-hidden="true" />
      </Button>
    </div>
  );
}
