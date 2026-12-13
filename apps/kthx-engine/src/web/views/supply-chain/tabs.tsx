import { ArrowRight, Box, GitBranch, Hammer } from 'lucide-react';
import { Button } from '../../ui/button.tsx';
import { PageHeader } from '../../ui/page.tsx';
import { Tabs } from '../../ui/tabs.tsx';

export type SupplyChainTab = 'sources' | 'builds' | 'artifacts';

const TABS = [
  {
    id: 'sources',
    label: 'Sources',
    path: '/sources',
    icon: <GitBranch aria-hidden="true" className="size-3.5" />,
  },
  {
    id: 'builds',
    label: 'Builds',
    path: '/builds',
    icon: <Hammer aria-hidden="true" className="size-3.5" />,
  },
  {
    id: 'artifacts',
    label: 'Artifacts',
    path: '/artifacts',
    icon: <Box aria-hidden="true" className="size-3.5" />,
  },
] as const;

export function SupplyChainHeader({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  return (
    <PageHeader
      title="Supply chain"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() => onNavigate('/deploys')}
        >
          Deploys <ArrowRight aria-hidden="true" />
        </Button>
      }
    />
  );
}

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
        variant="pill"
        className="max-sm:gap-0 max-sm:[&>button]:px-2 max-sm:[&>button]:text-xs"
      />
    </div>
  );
}
