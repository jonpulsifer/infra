import { ArrowRight } from 'lucide-react';
import supplyChainFlow from '../../client/diagrams/supply-chain.svg';
import { Flow } from '../../components/flow.tsx';
import { Button } from '../../ui/button.tsx';
import { type TabItem, Tabs } from '../../ui/tabs.tsx';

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
  counts,
  onNavigate,
}: {
  readonly current: SupplyChainTab;
  readonly counts?: Partial<Record<SupplyChainTab, number>>;
  readonly onNavigate: (path: string) => void;
}) {
  const items: TabItem[] = TABS.map((tab) => ({
    id: tab.id,
    label: tab.label,
    ...(counts?.[tab.id] !== undefined ? { count: counts[tab.id] } : {}),
  }));

  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Tabs
        label="Supply chain"
        items={items}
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

export function SupplyChainFlow() {
  return (
    <Flow
      src={supplyChainFlow}
      label="How a Source becomes something that is serving"
      alt="Source and Build produce an Artifact through one BuildKit program on any of three routes; the gate verifies, caps the level and signs; the Artifact plus pinned config references becomes a Deploy, admitted by a signature check."
    />
  );
}
