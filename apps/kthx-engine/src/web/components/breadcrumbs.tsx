import { WORDMARK } from '../brand.ts';
import { settingsRoute, visibleSettings } from '../settings-path.ts';

export interface Crumb {
  readonly label: string;
  readonly path?: string;
}

const SUPPLY_CHAIN: Record<string, string> = {
  builds: 'Builds',
  sources: 'Sources',
  artifacts: 'Artifacts',
};

const DEVELOPER: Record<string, string> = {
  cli: 'CLI',
  sdk: 'SDK',
  mcp: 'MCP',
};

function sentence(segment: string): string {
  return segment.charAt(0).toUpperCase() + segment.slice(1);
}

function trail(
  path: string,
  settingsOwner: boolean,
  chatAdmin: boolean,
  superAdmin: boolean,
  crewOwner: boolean,
): Crumb[] {
  const [head, ...rest] = path.split('/').filter(Boolean);
  if (head === undefined || head === 'overview')
    return [{ label: 'Overview', path: '/overview' }];

  if (path === '/auth/passkeys') return [{ label: 'Passkeys' }];
  if (path === '/terminal')
    return [{ label: 'Crew', path: '/mate' }, { label: 'Terminal' }];
  if (path === '/agents') return [{ label: 'Agents', path: '/agents' }];

  const settings = settingsRoute(path);
  if (settings) {
    const page = settings.page;
    return [
      { label: 'Settings', path: '/settings/account' },
      {
        label: !page
          ? 'Not found'
          : visibleSettings(
                settingsOwner,
                chatAdmin,
                superAdmin,
                crewOwner,
              ).includes(page)
            ? page.label
            : 'Access required',
      },
    ];
  }

  const stage = SUPPLY_CHAIN[head];
  if (stage !== undefined) {
    const crumbs: Crumb[] = [
      { label: 'Supply chain', path: '/builds' },
      { label: stage, path: `/${head}` },
    ];
    if (rest[0]) crumbs.push({ label: `#${rest[0]}`, path });
    return crumbs;
  }

  if (head === 'deploys') {
    const crumbs: Crumb[] = [{ label: 'Deploys', path: '/deploys' }];
    if (rest[0]) crumbs.push({ label: `#${rest[0]}`, path });
    return crumbs;
  }

  const developer = DEVELOPER[rest[0] ?? ''];
  if (head === 'developer' && developer !== undefined && rest.length === 1) {
    return [{ label: developer, path }];
  }

  if (head === 'mate') {
    if (rest[0] === 'automations' && rest[1]) {
      return [
        { label: 'Agents', path: '/agents' },
        { label: 'Automations', path: '/mate/automations' },
        { label: rest[1] === 'new' ? 'New Automation' : 'Edit Automation' },
      ];
    }
    if (rest[0] === 'automations')
      return [{ label: 'Agents', path: '/agents' }, { label: 'Automations' }];
    if (
      rest.length === 1 &&
      (rest[0] === 'sessions' ||
        rest[0] === 'analytics' ||
        rest[0] === 'workflows')
    ) {
      return [{ label: 'Crew', path: '/mate' }, { label: sentence(rest[0]) }];
    }
    if (!rest[0]) return [{ label: 'Chat', path: '/mate' }];
    let label = rest[0];
    try {
      label = decodeURIComponent(label);
    } catch {}
    return [
      { label: 'Chat', path: '/mate' },
      { label, path },
    ];
  }

  if (head === 'datastores') {
    return [{ label: 'Datastores', path: '/datastores' }];
  }

  if (head === 'sites' && rest[0]) {
    return [
      { label: 'Apps', path: '/apps' },
      { label: rest[0], path },
    ];
  }

  const crumbs: Crumb[] = [{ label: 'Apps', path: '/apps' }];
  const tail = head === 'apps' ? rest : [head];
  if (tail[0] === 'new') {
    crumbs.push({ label: 'New App', path: '/apps/new' });
  } else if (tail[0]) {
    crumbs.push({ label: tail[0], path });
  }
  return crumbs;
}

export function crumbsFor(
  path: string,
  settingsOwner = true,
  chatAdmin = settingsOwner,
  superAdmin = settingsOwner,
  crewOwner = settingsOwner,
): readonly Crumb[] {
  const crumbs = trail(path, settingsOwner, chatAdmin, superAdmin, crewOwner);
  return crumbs.map((crumb, index) =>
    index === crumbs.length - 1 ? { label: crumb.label } : crumb,
  );
}

export function Breadcrumbs({
  path,
  onNavigate,
  settingsOwner,
  chatAdmin,
  superAdmin,
  crewOwner,
}: {
  readonly settingsOwner: boolean;
  readonly chatAdmin: boolean;
  readonly superAdmin?: boolean;
  readonly crewOwner?: boolean;
  readonly path: string;
  readonly onNavigate: (path: string) => void;
}) {
  const crumbs = crumbsFor(
    path,
    settingsOwner,
    chatAdmin,
    superAdmin,
    crewOwner,
  );

  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] font-bold tracking-wider text-muted-foreground">
        <li className="shrink-0">{WORDMARK} /</li>
        {crumbs.map((crumb, index) => (
          <li key={crumb.label} className="flex min-w-0 items-center gap-1.5">
            {index > 0 ? <span aria-hidden="true">/</span> : null}
            {crumb.path === undefined ? (
              <span aria-current="page" className="truncate text-foreground">
                {crumb.label}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onNavigate(crumb.path ?? '/')}
                className="truncate rounded-sm hover:text-foreground focus-visible:-outline-offset-2"
              >
                {crumb.label}
              </button>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
