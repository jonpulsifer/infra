import { useCallback, useEffect, useState } from 'react';
import type { Principal } from '../commands/types.ts';
import { CrewSignInRequired, readSession, signOut } from './auth-client.ts';
import { pageTitle } from './brand.ts';
import { command } from './client.ts';
import { AppShell } from './components/shell.tsx';
import { isCrewHost } from './crew.ts';
import {
  matchesMember,
  memberView,
  stopImpersonating,
} from './impersonation.ts';
import { isAdminPrincipal, isSettingsOwner } from './role.ts';
import { canonicalAgentsPath, useRoute } from './router.ts';
import { SESSION_EXPIRED_EVENT } from './session-events.ts';
import { settingsRoute } from './settings-path.ts';
import { THEMES, type Theme, useTheme } from './theme.ts';
import {
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from './ui/dropdown-menu.tsx';
import { ErrorState } from './ui/error-state.tsx';
import { Page } from './ui/page.tsx';
import { SidebarTrigger } from './ui/sidebar.tsx';
import { BuildScreen, DeployScreen } from './views/apps/deploy-detail.tsx';
import { AppsScreen } from './views/apps/list.tsx';
import { NewAppScreen } from './views/apps/new/index.tsx';
import { WorkspaceScreen } from './views/apps/workspace.tsx';
import { Gate } from './views/auth/gate.tsx';
import { MemberBanner } from './views/auth/impersonation.tsx';
import { Onboarding } from './views/auth/onboarding.tsx';
import { OperatorPasskeys } from './views/auth/operator-passkeys.tsx';
import { CliScreen } from './views/developer/cli.tsx';
import { McpScreen } from './views/developer/mcp.tsx';
import { SdkScreen } from './views/developer/sdk.tsx';
import { FunctionScreen } from './views/functions/editor.tsx';
import { FunctionsScreen } from './views/functions/list.tsx';
import { AgentsScreen } from './views/mate/agents-screen.tsx';
import { AnalyticsScreen } from './views/mate/analytics.tsx';
import { AutomationsScreen } from './views/mate/automations.tsx';
import { MateScreen } from './views/mate/index.tsx';
import { SessionsScreen } from './views/mate/inventory.tsx';
import { resetSessionsStore } from './views/mate/lib/sessions-store.ts';
import { TerminalScreen } from './views/mate/terminal.tsx';
import { WorkflowConsole } from './views/mate/workflow-console.tsx';
import { Capacity } from './views/operations/capacity.tsx';
import { DatastoreScreen } from './views/operations/datastore-detail.tsx';
import { DatastoresScreen } from './views/operations/datastores.tsx';
import { DeploysScreen } from './views/operations/deploys.tsx';
import { SettingsScreen } from './views/settings/layout.tsx';
import { OpenSite } from './views/sites/open.tsx';
import { SiteScreen } from './views/sites/site.tsx';
import { ArtifactsScreen } from './views/supply-chain/artifacts.tsx';
import { BuildsScreen } from './views/supply-chain/builds.tsx';
import { SourcesScreen } from './views/supply-chain/sources.tsx';

type Gatekeeping =
  | { readonly state: 'asking' }
  | { readonly state: 'unavailable' }
  | {
      readonly state: 'anonymous';
      readonly claimed: boolean;
      readonly gatewayUnlinked: boolean;
    }
  | { readonly state: 'signed-in'; readonly principal: Principal };

export type Configuration =
  | { readonly state: 'asking' }
  | { readonly state: 'unconfigured'; readonly manifest: unknown }
  | {
      readonly state: 'configured';
    };

const ASK_TIMEOUT_MS = 10_000;

function retryCrewSession() {
  if (!isCrewHost()) return;
  try {
    const key = 'crew:last-session-retry';
    const now = Date.now();
    if (now - Number(sessionStorage.getItem(key)) < 60_000) return;
    sessionStorage.setItem(key, String(now));
    location.reload();
  } catch {
    // Keep the manual gate when storage is unavailable.
  }
}

export function App() {
  const route = useRoute();
  const [gate, setGate] = useState<Gatekeeping>({ state: 'asking' });
  const [installation, setInstallation] = useState<Configuration>({
    state: 'asking',
  });
  const [version, setVersion] = useState<string | null>(null);
  const [crewSignIn, setCrewSignIn] = useState(false);
  const [ownerSignInUrl, setOwnerSignInUrl] = useState<string>();

  const openSite = /^\/open-site\/([a-z0-9-]{1,63})(?:\?(.*))?$/.exec(
    route.path,
  );
  const screenPath = landingPath(
    route.path,
    gate.state === 'signed-in' ? gate.principal : null,
  );
  useEffect(() => {
    document.title = isCrewHost() ? 'Crew' : titleOf(screenPath);
  }, [screenPath]);

  useEffect(() => {
    let live = true;
    readSession()
      .then(
        ({
          principal,
          claimed,
          gatewayUnlinked,
          ownerSignInUrl,
          crewSignIn,
        }) => {
          if (!live) return;
          if (
            memberView &&
            (!matchesMember(memberView, principal) ||
              Date.now() >= memberView.expiresAt)
          )
            throw Error('Member view unavailable');
          setOwnerSignInUrl(ownerSignInUrl);
          setCrewSignIn(crewSignIn === true);
          setGate(
            principal === null
              ? { state: 'anonymous', claimed, gatewayUnlinked }
              : { state: 'signed-in', principal },
          );
        },
      )
      .catch((error) => {
        if (!live) return;
        if (error instanceof CrewSignInRequired) {
          if (!memberView) retryCrewSession();
          setCrewSignIn(true);
          setGate({
            state: 'anonymous',
            claimed: true,
            gatewayUnlinked: false,
          });
        } else {
          setGate({ state: 'unavailable' });
        }
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const onExpired = () => {
      if (!memberView && isCrewHost()) {
        setCrewSignIn(true);
        retryCrewSession();
      }
      setGate({ state: 'anonymous', claimed: true, gatewayUnlinked: false });
    };
    addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    const timer = memberView
      ? setTimeout(onExpired, Math.max(0, memberView.expiresAt - Date.now()))
      : undefined;
    return () => {
      clearTimeout(timer);
      removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
    };
  }, []);

  useEffect(() => {
    if (gate.state !== 'signed-in') {
      setInstallation({ state: 'asking' });
      return;
    }
    let live = true;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    Promise.race([
      command('getInstallationManifest', {}),
      new Promise<null>((resolve) => {
        deadline = setTimeout(() => resolve(null), ASK_TIMEOUT_MS);
      }),
    ])
      .then((result) => {
        if (!live) return;
        if (result?.ok) setVersion(result.value.version);
        setInstallation(
          result?.ok && !result.value.configured
            ? { state: 'unconfigured', manifest: result.value.manifest }
            : { state: 'configured' },
        );
      })
      .catch(() => {
        if (live) {
          setInstallation({ state: 'configured' });
        }
      })
      .finally(() => clearTimeout(deadline));
    return () => {
      live = false;
      clearTimeout(deadline);
    };
  }, [gate.state]);

  if (gate.state === 'asking') return null;

  if (gate.state === 'unavailable') {
    if (memberView) return <MemberBanner />;
    return (
      <main className="grid min-h-dvh place-items-center p-5">
        <ErrorState
          layout="screen"
          code="SIGN-IN UNAVAILABLE"
          title="We couldn’t verify your session"
          message="Check that Tailscale is connected with your household account, then try again."
          onRetry={() => location.reload()}
        />
      </main>
    );
  }

  if (gate.state === 'anonymous') {
    if (memberView) return <MemberBanner />;
    return (
      <Gate
        claimed={gate.claimed}
        gatewayUnlinked={gate.gatewayUnlinked}
        ownerSignInUrl={ownerSignInUrl}
        crewSignIn={crewSignIn}
        localPasskey={!!openSite}
        onSignedIn={(principal) => {
          resetSessionsStore();
          setGate({ state: 'signed-in', principal });
        }}
      />
    );
  }

  if (openSite?.[1]) {
    if (memberView) return <MemberBanner name={gate.principal.displayName} />;
    return (
      <OpenSite
        key={route.path}
        site={openSite[1]}
        next={new URLSearchParams(openSite[2]).get('next') ?? '/'}
      />
    );
  }

  return (
    <SignedIn
      principal={gate.principal}
      installation={installation}
      version={version}
      path={screenPath}
      onNavigate={route.navigate}
      onConfigured={() => setInstallation({ state: 'configured' })}
      onSignOut={() => {
        if (memberView) return void stopImpersonating();
        void signOut().then(() =>
          setGate({
            state: 'anonymous',
            claimed: true,
            gatewayUnlinked: false,
          }),
        );
      }}
    />
  );
}

export function SignedIn({
  principal,
  installation,
  version = null,
  path,
  onNavigate,
  onConfigured,
  onSignOut,
}: {
  readonly principal: Principal;
  readonly installation: Configuration;
  readonly version?: string | null;
  readonly path: string;
  onNavigate(path: string): void;
  onConfigured(): void;
  onSignOut(): void;
}) {
  const [theme, setTheme] = useTheme();
  const [newChatRevision, setNewChatRevision] = useState(0);
  const navigate = useCallback(
    (next: string) => {
      if (next === '/mate' && path === '/mate') {
        setNewChatRevision((revision) => revision + 1);
      }
      onNavigate(next);
    },
    [onNavigate, path],
  );

  if (installation.state === 'asking') return null;

  if (installation.state === 'unconfigured' && isAdminPrincipal(principal)) {
    return (
      <Onboarding
        settingsOwner={isSettingsOwner(principal)}
        initial={installation.manifest}
        onDone={(next) => {
          onConfigured();
          if (next !== null) onNavigate(next);
        }}
      />
    );
  }

  return (
    <AppShell
      path={splitPath(canonicalAgentsPath(path)).pathname}
      onNavigate={navigate}
      principal={principal}
      version={version}
      themeControl={<ThemeOptions theme={theme} setTheme={setTheme} />}
      onSignOut={onSignOut}
    >
      <Screen
        key={newChatRevision}
        version={version}
        principal={principal}
        path={path}
        onNavigate={navigate}
      />
    </AppShell>
  );
}

const DEFAULT_PRINCIPAL: Principal = {
  id: 'operator',
  displayName: 'Operator',
  role: 'admin',
};

const DEVELOPER_TITLES: Readonly<Record<string, string>> = {
  '/developer/cli': 'CLI',
  '/developer/sdk': 'SDK',
  '/developer/mcp': 'MCP',
};

function siteNameOf(path: string): string | null {
  return path.match(/^\/sites\/(.+)$/)?.[1] ?? null;
}

export function landingPath(path: string, principal: Principal | null): string {
  return path === '/' && principal !== null ? '/mate' : path;
}

export function splitPath(raw: string): { pathname: string; search: string } {
  const index = raw.indexOf('?');
  if (index === -1) return { pathname: raw, search: '' };
  return { pathname: raw.slice(0, index), search: raw.slice(index + 1) };
}

export function titleOf(rawPath: string): string {
  const { pathname: path } = splitPath(canonicalAgentsPath(rawPath));
  if (path === '/terminal') return pageTitle('Terminal');
  if (path === '/mate/analytics') return pageTitle('Analytics');
  if (path === '/mate/sessions') return pageTitle('Sessions');
  if (path === '/mate/workflows') return pageTitle('Workflows');
  if (path === '/mate/automations/new') return pageTitle('New Automation');
  if (path.startsWith('/mate/automations/'))
    return pageTitle('Edit Automation');
  if (path === '/mate/automations') return pageTitle('Automations');
  if (path === '/mate' || path.startsWith('/mate/')) return pageTitle('Chat');
  if (path === '/agents') return pageTitle('Agents');
  if (path === '/auth/passkeys') return pageTitle('Passkeys');
  if (settingsRoute(path)) return pageTitle('Settings');
  if (path.startsWith('/sources')) return pageTitle('Sources');
  if (path.startsWith('/artifacts')) return pageTitle('Artifacts');
  if (path.startsWith('/datastores')) return pageTitle('Datastores');
  if (path.startsWith('/functions')) return pageTitle('Functions');
  if (path.startsWith('/apps/new')) return pageTitle('New App');
  if (path.startsWith('/deploys')) {
    const [deployId, section] = path.slice('/deploys/'.length).split('/');
    if (section === 'release') return pageTitle('Live release');
    return deployId ? pageTitle(`Deploy #${deployId}`) : pageTitle('Deploys');
  }
  if (path.startsWith('/builds')) {
    const buildId = path.replace(/^\/builds\/?/, '');
    return buildId ? pageTitle(`Build #${buildId}`) : pageTitle('Builds');
  }
  const site = siteNameOf(path);
  if (site !== null) return pageTitle(site);
  const developer = DEVELOPER_TITLES[path];
  if (developer !== undefined) return pageTitle(developer);
  if (path === '/' || path === '/overview' || path === '') return pageTitle();
  if (path === '/apps') return pageTitle('Apps');
  const appName = path.replace(/^\/apps\//, '').replace(/^\//, '');
  return pageTitle(appName);
}

export function Screen({
  version,
  principal = DEFAULT_PRINCIPAL,
  path: rawPath,
  onNavigate,
}: {
  readonly version?: string | null;
  principal?: Principal;
  path: string;
  onNavigate: (path: string) => void;
}) {
  const { pathname: path, search } = splitPath(canonicalAgentsPath(rawPath));
  if (path === '/terminal')
    return <TerminalScreen admin={isAdminPrincipal(principal)} />;
  if (path === '/mate/analytics')
    return (
      <AnalyticsScreen
        admin={isAdminPrincipal(principal)}
        workflowOperator={isAdminPrincipal(principal) && !memberView}
      />
    );
  if (path === '/mate/sessions')
    return <SessionsScreen onNavigate={onNavigate} />;
  if (path === '/mate/workflows')
    return (
      <WorkflowConsole admin={isAdminPrincipal(principal) && !memberView} />
    );
  if (path === '/mate/automations' || path.startsWith('/mate/automations/'))
    return (
      <AutomationsScreen
        key={rawPath}
        initialProfile={new URLSearchParams(search).get('agent') ?? ''}
        editor={
          path === '/mate/automations'
            ? undefined
            : path.slice('/mate/automations/'.length)
        }
        admin={isAdminPrincipal(principal)}
        onNavigate={onNavigate}
      />
    );
  if (path === '/mate' || path.startsWith('/mate/')) {
    const params = new URLSearchParams(search);
    const rawThread = path.replace(/^\/mate\/?/, '') || (params.get('t') ?? '');
    let threadId: string | null = null;
    if (rawThread) {
      try {
        threadId = decodeURIComponent(rawThread);
      } catch {
        threadId = rawThread;
      }
    }
    const initialSpace = params.get('space');
    return (
      <MateScreen
        sidebarTrigger={<SidebarTrigger className="size-11 md:hidden" />}
        version={version}
        inspect={params.get('trace') === '1'}
        principal={principal}
        threadId={threadId}
        onNavigate={onNavigate}
        initialAsk={[params.get('ask'), params.get('context')]
          .filter(Boolean)
          .join('\n\n')}
        initialSpace={initialSpace}
        initialProfile={params.get('profile')}
        initialSite={params.get('site')}
      />
    );
  }
  if (path === '/agents')
    return (
      <AgentsScreen
        principal={principal}
        search={search}
        onNavigate={onNavigate}
      />
    );
  if (path === '/auth/passkeys')
    return (
      <Page width="focus">
        {isSettingsOwner(principal) ? (
          <OperatorPasskeys />
        ) : (
          <ErrorState
            title="Access required"
            message="Only the owner can manage passkeys."
          />
        )}
      </Page>
    );
  if (settingsRoute(path))
    return (
      <SettingsScreen
        principal={principal}
        path={path}
        onNavigate={onNavigate}
      />
    );
  if (path.startsWith('/sources'))
    return <SourcesScreen onNavigate={onNavigate} />;
  if (path.startsWith('/artifacts'))
    return <ArtifactsScreen onNavigate={onNavigate} />;
  if (path.startsWith('/datastores')) {
    const datastoreId = path.replace(/^\/datastores\/?/, '');
    return datastoreId ? (
      <DatastoreScreen
        key={datastoreId}
        datastoreId={datastoreId}
        onNavigate={onNavigate}
      />
    ) : (
      <DatastoresScreen
        isAdmin={isAdminPrincipal(principal)}
        onNavigate={onNavigate}
      />
    );
  }
  if (path.startsWith('/functions')) {
    const name = path.replace(/^\/functions\/?/, '') || null;
    if (name === 'new') {
      return <FunctionScreen key="new" name={null} onNavigate={onNavigate} />;
    }
    return name ? (
      <FunctionScreen key={name} name={name} onNavigate={onNavigate} />
    ) : (
      <FunctionsScreen onNavigate={onNavigate} />
    );
  }
  if (path.startsWith('/apps/new')) {
    if (!isAdminPrincipal(principal))
      return <AppsScreen isAdmin={false} onNavigate={onNavigate} />;
    const draftId = path.replace(/^\/apps\/new\/?/, '') || null;
    return (
      <NewAppScreen key="apps-new" draftId={draftId} onNavigate={onNavigate} />
    );
  }
  if (path.startsWith('/deploys')) {
    const [deployId, section] = path.slice('/deploys/'.length).split('/');
    return deployId ? (
      <DeployScreen
        key={path}
        release={section === 'release'}
        deployId={deployId}
        isAdmin={isAdminPrincipal(principal)}
        onNavigate={onNavigate}
      />
    ) : (
      <DeploysScreen
        onNavigate={onNavigate}
        isAdmin={isAdminPrincipal(principal)}
      />
    );
  }
  if (path.startsWith('/builds')) {
    const buildId = path.replace(/^\/builds\/?/, '');
    return buildId ? (
      <BuildScreen
        key={buildId}
        buildId={buildId}
        isAdmin={isAdminPrincipal(principal)}
        onNavigate={onNavigate}
      />
    ) : (
      <BuildsScreen
        onNavigate={onNavigate}
        isAdmin={isAdminPrincipal(principal)}
      />
    );
  }
  const site = siteNameOf(path);
  if (site !== null) {
    return (
      <SiteScreen
        key={site}
        name={site}
        onNavigate={onNavigate}
        principal={principal}
        isAdmin={isAdminPrincipal(principal)}
      />
    );
  }
  if (path === '/developer/cli') return <CliScreen />;
  if (path === '/developer/sdk') return <SdkScreen />;
  if (path === '/developer/mcp')
    return (
      <McpScreen
        onNavigate={isSettingsOwner(principal) ? onNavigate : undefined}
      />
    );
  if (path === '/' || path === '/overview' || path === '')
    return isAdminPrincipal(principal) && !memberView ? (
      <Capacity />
    ) : (
      <AppsScreen isAdmin={false} onNavigate={onNavigate} />
    );
  if (path === '/apps')
    return (
      <AppsScreen
        onNavigate={onNavigate}
        isAdmin={isAdminPrincipal(principal)}
      />
    );
  if (path.startsWith('/apps/')) {
    const appName = path.replace(/^\/apps\//, '');
    return (
      <WorkspaceScreen
        settingsOwner={isSettingsOwner(principal)}
        key={appName}
        appName={appName}
        isAdmin={isAdminPrincipal(principal)}
        onNavigate={onNavigate}
      />
    );
  }
  const appName = path.slice(1);
  return (
    <WorkspaceScreen
      settingsOwner={isSettingsOwner(principal)}
      key={appName}
      appName={appName}
      isAdmin={isAdminPrincipal(principal)}
      onNavigate={onNavigate}
    />
  );
}

function ThemeOptions({
  theme,
  setTheme,
}: {
  theme: Theme;
  setTheme: (theme: Theme) => void;
}) {
  return (
    <>
      <DropdownMenuLabel>Theme</DropdownMenuLabel>
      <DropdownMenuRadioGroup aria-label="Theme" value={theme}>
        {THEMES.map(({ id, icon: Icon, label }) => (
          <DropdownMenuRadioItem
            key={id}
            value={id}
            onSelect={() => setTheme(id)}
          >
            <Icon aria-hidden="true" className="size-4" />
            {label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}
