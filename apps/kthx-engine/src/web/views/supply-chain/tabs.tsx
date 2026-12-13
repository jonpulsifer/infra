import { ArrowRight } from 'lucide-react';
import { Button } from '../../ui/button.tsx';
import { Tabs } from '../../ui/tabs.tsx';

export type SupplyChainTab = 'sources' | 'builds' | 'artifacts';

const TABS = [
  { id: 'sources', label: 'Sources', path: '/sources' },
  { id: 'builds', label: 'Builds', path: '/builds' },
  { id: 'artifacts', label: 'Artifacts', path: '/artifacts' },
] as const satisfies readonly {
  id: SupplyChainTab;
  label: string;
  path: string;
}[];

export function SupplyChainTabs({
  current,
  onNavigate,
}: {
  readonly current: SupplyChainTab;
  readonly onNavigate: (path: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Tabs
        label="Supply chain"
        items={TABS}
        current={current}
        onSelect={(id) => {
          const tab = TABS.find((candidate) => candidate.id === id);
          if (tab) onNavigate(tab.path);
        }}
        className="flex-1"
      />
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => onNavigate('/deploys')}
        className="text-muted-foreground"
      >
        <span>Deploys</span>
        <ArrowRight aria-hidden="true" className="size-3.5" />
      </Button>
    </div>
  );
}
