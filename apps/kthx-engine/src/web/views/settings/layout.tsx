import type { ReactNode } from 'react';
import type { Principal } from '../../../commands/types.ts';
import { isAdminPrincipal } from '../../role.ts';
import { Eyebrow } from '../../ui/card.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import { AgentTokens } from '../auth/agent-tokens.tsx';
import { MemberPicker } from '../auth/impersonation.tsx';
import { InstallationSettings } from '../auth/installation.tsx';
import { OperatorPasskeys } from '../auth/operator-passkeys.tsx';
import { Connectors } from '../mate/connectors.tsx';
import { MateSettingsPanel } from '../mate/settings.tsx';
import { RepositoriesScreen } from '../repos/list.tsx';
import { TargetsScreen } from '../targets/list.tsx';
import {
  ArtifactRegistries,
  Builders,
  ExternalMcp,
  SourceBuckets,
} from './connections.tsx';

export type SettingsSection =
  | 'connections'
  | 'mate'
  | 'identity'
  | 'installation'
  | 'notifications'
  | 'danger';

const SECTIONS = [
  { id: 'connections', label: 'Connections' },
  { id: 'mate', label: 'Chat' },
  { id: 'identity', label: 'Identity' },
  { id: 'installation', label: 'Installation' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'danger', label: 'Danger zone' },
] as const satisfies readonly { id: SettingsSection; label: string }[];

export function SettingsLayout({
  section,
  sections = SECTIONS,
  onNavigate,
  children,
}: {
  readonly section: SettingsSection;
  readonly sections?: readonly { id: SettingsSection; label: string }[];
  readonly onNavigate: (path: string) => void;
  readonly children: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <header>
        <Eyebrow>Administration</Eyebrow>
        <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">
          Settings
        </h1>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">
          Connections and control-plane policy share one quiet administrative
          home.
        </p>
      </header>
      <div className="grid overflow-hidden rounded-sm border border-border bg-card lg:grid-cols-[230px_minmax(0,1fr)]">
        <aside className="border-b border-border p-3 lg:border-r lg:border-b-0 lg:p-5">
          <Eyebrow className="hidden lg:inline">Sections</Eyebrow>
          <Tabs
            variant="pill"
            label="Settings sections"
            items={sections}
            current={section}
            onSelect={(id) => onNavigate(`/settings/${id}`)}
            className="overflow-x-auto lg:mt-3 lg:flex-col lg:flex-nowrap lg:items-stretch"
          />
        </aside>
        <article className="min-w-0 p-4 sm:p-6 lg:p-8">{children}</article>
      </div>
    </div>
  );
}

export function EmptySettingsSection({
  eyebrow,
  title,
  children,
}: {
  readonly eyebrow: string;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="mt-1 text-2xl font-semibold tracking-tight">{title}</h2>
      <p className="mt-2 max-w-prose text-sm leading-6 text-muted-foreground">
        {children}
      </p>
    </section>
  );
}

export function SettingsScreen({
  search = '',
  principal,
  path,
  onNavigate,
}: {
  readonly principal?: Principal;
  readonly search?: string;
  readonly path: string;
  readonly onNavigate: (path: string) => void;
}) {
  const admin = principal === undefined || isAdminPrincipal(principal);
  if (path === '/settings/mate/agents')
    return (
      <MateSettingsPanel
        search={search}
        principal={principal}
        path={path}
        onNavigate={onNavigate}
      />
    );
  const visibleSections = admin
    ? SECTIONS
    : SECTIONS.filter((item) => item.id === 'mate');
  const requested = path.replace(/^\/settings\/?/, '').split('/')[0] ?? '';
  const allowed = visibleSections.some((item) => item.id === requested);
  const section: SettingsSection = allowed
    ? (requested as SettingsSection)
    : admin
      ? 'connections'
      : 'mate';

  return (
    <SettingsLayout
      section={section}
      sections={visibleSections}
      onNavigate={onNavigate}
    >
      {section === 'connections' && admin ? (
        <ConnectionsSettings onNavigate={onNavigate} />
      ) : section === 'mate' ? (
        <MateSettingsPanel
          principal={principal}
          path={path}
          onNavigate={onNavigate}
        />
      ) : section === 'identity' && admin ? (
        <div className="space-y-8">
          <section className="space-y-1">
            <Eyebrow>Signed in as</Eyebrow>
            <h2 className="text-2xl font-semibold tracking-tight">
              {principal?.displayName}
            </h2>
            <p className="text-sm text-muted-foreground">
              {principal?.personLogin} ·{' '}
              {principal?.installationOwner
                ? 'Owner · Super-admin'
                : 'Administrator'}{' '}
              ·{' '}
              {principal?.personId
                ? 'Tailscale'
                : principal?.installationOwner
                  ? 'Passkey'
                  : 'Console'}
            </p>
          </section>
          {principal?.installationOwner && <MemberPicker />}
          {principal?.installationOwner === false ? (
            <p>
              Only the installation owner manages passkeys and agent tokens.
            </p>
          ) : (
            <>
              <OperatorPasskeys />
              <AgentTokens />
            </>
          )}
        </div>
      ) : section === 'installation' && admin ? (
        <InstallationSettings />
      ) : section === 'notifications' && admin ? (
        <EmptySettingsSection
          eyebrow="Settings / notifications"
          title="Notifications"
        >
          No notification destinations are configured. Operational state stays
          visible in Overview until this installation gains a delivery command.
        </EmptySettingsSection>
      ) : (
        <EmptySettingsSection
          eyebrow="Settings / danger zone"
          title="Destructive controls"
        >
          Destructive acts remain beside the objects they affect, where their
          impact can be named precisely. There is no installation-wide delete.
        </EmptySettingsSection>
      )}
    </SettingsLayout>
  );
}

function ConnectionsSettings({
  onNavigate,
}: {
  readonly onNavigate: (path: string) => void;
}) {
  return (
    <section>
      <Eyebrow>Settings / connections</Eyebrow>
      <h2 className="mt-1 text-2xl font-semibold tracking-tight">
        Connected systems
      </h2>
      <div className="mt-5">
        <Connectors />
      </div>
      <ExternalMcp />
      <div className="mt-8">
        <Eyebrow>Build &amp; deploy</Eyebrow>
      </div>
      <div className="mt-6 divide-y divide-border border-y border-border">
        <RepositoriesScreen embedded />
        <SourceBuckets />
        <Builders />
        <ArtifactRegistries />
        <TargetsScreen embedded onNavigate={onNavigate} />
      </div>
    </section>
  );
}
