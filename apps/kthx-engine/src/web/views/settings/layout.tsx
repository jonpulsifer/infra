import { LockKeyhole, Search } from 'lucide-react';
import { type ReactNode, useContext } from 'react';
import type { Principal } from '../../../commands/types.ts';
import { OpenPalette } from '../../components/command-palette.tsx';
import { isSettingsOwner } from '../../role.ts';
import {
  canSeeChatAdministration,
  SETTINGS_GROUPS,
  type SettingsPage,
  settingsRoute,
  visibleSettings,
} from '../../settings-path.ts';
import { THEMES, useTheme } from '../../theme.ts';
import { Button } from '../../ui/button.tsx';
import { Eyebrow } from '../../ui/card.tsx';
import { AgentTokens } from '../auth/agent-tokens.tsx';
import { HouseholdAccess } from '../auth/household-access.tsx';
import { OperatorPasskeys } from '../auth/operator-passkeys.tsx';
import { InstallationSettings } from '../auth/installation.tsx';
import { OperatorPasskeys } from '../auth/operator-passkeys.tsx';
import { useSessionSnapshot } from '../mate/lib/sessions-store.ts';
import { MateSettingsPanel } from '../mate/settings.tsx';
import { RepositoriesScreen } from '../repos/list.tsx';
import { TargetsScreen } from '../targets/list.tsx';
import { BuildInfrastructure, ExternalMcp } from './connections.tsx';

import { SettingsDrafts } from './drafts.tsx';

function SettingsLayout({
  page,
  pages,
  onNavigate,
  children,
}: {
  readonly page: SettingsPage | undefined;
  readonly pages: readonly SettingsPage[];
  readonly onNavigate: (path: string) => void;
  readonly children: ReactNode;
}) {
  const search = useContext(OpenPalette);
  const groups = SETTINGS_GROUPS.map((label) => ({
    label,
    items: pages.filter((item) => item.group === label),
  })).filter((group) => group.items.length);
  return (
    <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-[-0.035em]">Settings</h1>
        {search && (
          <Button
            size="sm"
            variant="ghost"
            className="text-muted-foreground"
            onClick={search}
          >
            <Search aria-hidden="true" /> Find settings
          </Button>
        )}
      </header>
      <div className="grid min-w-0 grid-cols-1 rounded-md border bg-card lg:grid-cols-[214px_minmax(0,1fr)] xl:grid-cols-[230px_minmax(0,1fr)]">
        <nav
          className="hidden space-y-6 border-r p-3 lg:block xl:p-5"
          aria-label="Settings sections"
        >
          {groups.map(({ label, items }) => (
            <section key={label} className="space-y-1">
              <Eyebrow className="mb-2 px-3">{label}</Eyebrow>
              {items.map((item) => (
                <a
                  key={item.id}
                  aria-current={page === item ? 'page' : undefined}
                  className="block rounded-full px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-secondary hover:text-foreground aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground"
                  href={`/settings/${item.id}`}
                  onClick={(event) => {
                    if (
                      event.button !== 0 ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey
                    )
                      return;
                    event.preventDefault();
                    onNavigate(`/settings/${item.id}`);
                  }}
                >
                  {item.label}
                </a>
              ))}
            </section>
          ))}
        </nav>
        <select
          aria-label="Settings section"
          className="w-full min-w-0 rounded-t-md border-b bg-card p-4 text-sm font-medium lg:hidden"
          value={page?.id ?? ''}
          onChange={(event) => onNavigate(`/settings/${event.target.value}`)}
        >
          {!page && (
            <option value="" disabled>
              Choose a setting
            </option>
          )}
          {groups.map(({ label, items }) => (
            <optgroup key={label} label={label}>
              {items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <article className="min-w-0 space-y-6 p-4 sm:p-6 xl:p-8">
          {children}
        </article>
      </div>
    </div>
  );
}

function Appearance() {
  const [theme, setTheme] = useTheme();
  return (
    <section className="space-y-3">
      <h3 className="text-base font-semibold">Theme</h3>
      <div className="flex flex-wrap items-center justify-between gap-3 sm:rounded-xl sm:border sm:p-4">
        <div>
          <p className="text-sm font-medium">Theme</p>
          <p className="text-xs text-muted-foreground">
            Also available in the account menu.
          </p>
        </div>
        <div
          role="group"
          aria-label="Theme"
          className="flex gap-1 max-sm:w-full"
        >
          {THEMES.map(({ id, icon: Icon, label }) => (
            <Button
              key={id}
              size="sm"
              variant={theme === id ? 'secondary' : 'ghost'}
              aria-label={label}
              aria-pressed={theme === id}
              className="capitalize max-sm:h-11 max-sm:flex-1 max-sm:px-1"
              onClick={() => setTheme(id)}
            >
              <Icon aria-hidden="true" className="max-[380px]:hidden" />
              {id}
            </Button>
          ))}
        </div>
      </div>
    </section>
  );
}

export function SettingsScreen({
  principal,
  path,
  onNavigate,
}: {
  readonly principal?: Principal;
  readonly path: string;
  readonly onNavigate: (path: string) => void;
}) {
  const sessions = useSessionSnapshot();
  const owner = isSettingsOwner(principal);
  const pages = visibleSettings(
    owner,
    canSeeChatAdministration(sessions, owner),
    sessions.me ? !!sessions.me.person.superAdmin : owner,
  );
  const route = settingsRoute(path);
  const page =
    route?.page && pages.includes(route.page) ? route.page : undefined;
  return (
    <SettingsLayout page={page} pages={pages} onNavigate={onNavigate}>
      {!page ? (
        <section className="space-y-3">
          <LockKeyhole aria-hidden="true" className="text-muted-foreground" />
          <h2 className="text-2xl font-semibold tracking-tight">
            {route?.page ? 'Access required' : 'Setting not found'}
          </h2>
          <p className="text-sm text-muted-foreground">
            {route?.page
              ? owner
                ? 'Your account cannot manage these Crew settings.'
                : 'Your account does not have access to this setting.'
              : 'This address doesn’t match a settings page.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onNavigate('/settings/account')}>
              Go to Account
            </Button>
            <Button variant="outline" onClick={() => onNavigate('/overview')}>
              Overview
            </Button>
          </div>
        </section>
      ) : page.id === 'repositories' ? (
        <>
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">
              Repositories
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Git sources connected to this installation.
            </p>
          </div>
          <RepositoriesScreen embedded />
        </>
      ) : page.id === 'build' ? (
        <BuildInfrastructure onNavigate={onNavigate} focus={route?.focus} />
      ) : page.id === 'targets' ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-2xl font-semibold tracking-tight">
                Deployment targets
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Where kthx can deploy your apps.
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onNavigate('/overview')}
            >
              Overview
            </Button>
          </div>
          <TargetsScreen
            embedded
            onNavigate={onNavigate}
            targetId={route?.targetId}
          />
        </>
      ) : page.id === 'identity' ? (
        <AgentTokens />
      ) : page.id === 'installation' ? (
        <InstallationSettings />
      ) : (
        <>
          <SettingsDrafts pages={pages} onNavigate={onNavigate}>
            <MateSettingsPanel
              principal={principal}
              path={route?.path ?? path}
              onNavigate={onNavigate}
            />
            {page.id === 'account' && <OperatorPasskeys />}
            {page.id === 'account' && owner && <HouseholdAccess />}
            {page.id === 'appearance' && <Appearance />}
            {page.id === 'channels' && <ExternalMcp />}
          </SettingsDrafts>
        </>
      )}
    </SettingsLayout>
  );
}
