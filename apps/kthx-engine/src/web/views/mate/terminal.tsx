import {
  connectRex,
  REX_PROTOCOL,
  type Rex,
  type Target,
} from '@repo/rex-client';
import {
  Cable,
  ChevronRight,
  Layers,
  Play,
  Plus,
  RefreshCw,
  SquareTerminal,
  Terminal,
  Unplug,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Octopus, RexMark } from '../../components/identity.tsx';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import { Page } from '../../ui/page.tsx';
import { cn } from '../../ui/utils.ts';
import { useSessionSnapshot } from './lib/sessions-store.ts';
import type { RexTargetView } from './lib/types.ts';

type Mode = 'Auto' | 'Direct' | 'Server';

function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: T[];
  value: T;
  onChange: (v: T) => void;
  disabled: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex gap-0.5 rounded-xl border bg-muted/60 p-0.5"
    >
      {options.map((item) => (
        <Button
          key={item}
          size="sm"
          aria-pressed={item === value}
          variant="ghost"
          className="text-muted-foreground aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground aria-pressed:shadow-sm"
          disabled={disabled}
          onClick={() => onChange(item)}
        >
          {item}
        </Button>
      ))}
    </div>
  );
}

function Console({ rex, id }: { rex: Rex; id: string }) {
  const element = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let stop = () => {};
    const fail = () => {
      if (live) {
        live = false;
        clearTimeout(timer);
        setError('Terminal unavailable. Detach and reopen the session.');
      }
    };
    async function open() {
      const { terminal } = await import('./ghostty.ts');
      if (!element.current || !live) return;
      let previous: string | undefined;
      let sizeRevision = 0;
      let resizing = false;
      let reading = false;
      let dirty = false;
      let delay = 80;
      const refresh = async () => {
        if (!live || resizing) return;
        clearTimeout(timer);
        if (reading) {
          dirty = true;
          return;
        }
        reading = true;
        const revision = sizeRevision;
        const screen = await rex.screen(id);
        reading = false;
        if (!live || resizing) return;
        if (revision === sizeRevision && screen !== previous) {
          previous = screen;
          snapshot(screen);
          delay = 80;
        } else delay = Math.min(1000, delay * 1.5);
        timer = setTimeout(update, dirty ? 0 : document.hidden ? 3000 : delay);
        dirty = false;
      };
      const update = () => void refresh().catch(fail);
      const { term, snapshot, dispose } = await terminal(element.current, {
        onData(data) {
          if (!live) return;
          if (
            data.length > 16384 ||
            new Blob([JSON.stringify(data)]).size > 60000
          ) {
            setError('Paste too large. Paste a smaller selection.');
            return;
          }
          setError('');
          void rex.write(id, data).then(update, fail);
        },
      });
      stop = dispose;
      if (!live) {
        stop();
        return;
      }
      term.onResize = (cols, rows) => {
        if (!live || cols < 1 || rows < 1) return;
        const revision = ++sizeRevision;
        resizing = true;
        previous = undefined;
        clearTimeout(timer);
        void rex.resize(id, cols, rows).then(() => {
          if (revision !== sizeRevision) return;
          resizing = false;
          update();
        }, fail);
      };
      term.onResize(term.cols, term.rows);
      term.focus();
    }
    void open().catch(fail);
    return () => {
      live = false;
      clearTimeout(timer);
      stop();
    };
  }, [rex, id]);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <div
        role="group"
        aria-label="Rex terminal"
        ref={element}
        className="rex-console min-h-0 w-full min-w-0 flex-1"
      />
    </>
  );
}

export function TerminalScreen({ admin }: { admin: boolean }) {
  const { me, web } = useSessionSnapshot();
  const [targetId, setTargetId] = useState<string>();
  const [mode, setMode] = useState<Mode>('Auto');
  const [attempt, retry] = useState(0);
  if (!me && web === 'loading') return <Page>Checking terminal access…</Page>;
  if (!admin || !me?.canManageAgents || !me.person.superAdmin || !me.rexHost)
    return (
      <Page>Terminal requires a configured Rex server and owner access.</Page>
    );
  const approved: RexTargetView[] = me.rexTargets?.length
    ? me.rexTargets
    : [
        { id: 'rex', label: 'Rex', host: me.rexHost, direct: true },
        ...(me.rexTallboyHost
          ? [
              {
                id: 'tallboy',
                label: 'Tallboy',
                host: me.rexTallboyHost,
                direct: true,
              },
            ]
          : []),
      ];
  const rows = me.rexRegistry?.rows;
  const targets = rows
    ? rows
        .filter((r) => r.enabled)
        .flatMap((r) => {
          const t = approved.find((item) => item.host === r.host);
          return t ? [{ ...t, label: r.name }] : [];
        })
    : approved;
  const selected =
    targets.find((t) => t.id === targetId) ??
    (rows
      ? targets.find((t) => t.host === rows.find((r) => r.isDefault)?.host)
      : targets[0]);
  if (!selected)
    return (
      <Page>Choose a default host in Settings → Workers &amp; Rex hosts.</Page>
    );
  return (
    <RexWorkspace
      key={`${selected.id}:${selected.host}:${attempt}:${mode}`}
      target={selected}
      targets={targets}
      setTargetId={targets.length > 1 ? setTargetId : undefined}
      mode={mode}
      setMode={setMode}
      retry={() => retry(attempt + 1)}
    />
  );
}

function RexWorkspace({
  target,
  targets,
  setTargetId,
  mode,
  setMode,
  retry,
}: {
  target: RexTargetView;
  targets: RexTargetView[];
  setTargetId?: (value: string) => void;
  mode: Mode;
  setMode: (m: Mode) => void;
  retry: () => void;
}) {
  const [rex, setRex] = useState<Rex | null>(null);
  const [route, setRoute] = useState<Mode>(
    mode === 'Server' || target.direct === false ? 'Server' : 'Direct',
  );
  const [disconnected, setDisconnected] = useState(false);
  const [refused, setRefused] = useState(false);
  const [sessions, setSessions] = useState<Target[]>([]);
  const [blocks, setBlocks] = useState<Target[]>([]);
  const [session, setSession] = useState('');
  const [active, setActive] = useState('');
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function run(work: () => Promise<void>) {
    setError('');
    setBusy(true);
    void work()
      .catch(() =>
        setError('Request failed. Refresh sessions before retrying.'),
      )
      .finally(() => setBusy(false));
  }
  function refresh() {
    if (!rex) return;
    setActive('');
    setSession('');
    setBlocks([]);
    run(async () => setSessions(await rex.sessions()));
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const lost = () => {
      setRex(null);
      setActive('');
      setDisconnected(true);
    };
    async function connect() {
      const routes: Mode[] =
        mode === 'Auto'
          ? target.direct === false
            ? ['Server']
            : ['Direct', 'Server']
          : [mode];
      for (const transport of routes) {
        if (signal.aborted) return;
        setRoute(transport);
        const direct = transport === 'Direct';
        const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
        const directHost = target.directPort
          ? `${target.host}:${target.directPort}`
          : target.host;
        const endpoint = direct
          ? `wss://${directHost}/api/control`
          : `${scheme}://${location.host}/api/mate/rex${target.id === 'rex' ? '' : `/${target.id}`}`;
        let client: Rex;
        try {
          const socket = new WebSocket(endpoint, REX_PROTOCOL);
          if (!direct) {
            socket.addEventListener('close', (event) => {
              if (event.code === 4403 && !signal.aborted) setRefused(true);
            });
          }
          client = await connectRex(
            socket,
            direct && mode === 'Auto' ? 4000 : 15000,
            signal,
            lost,
          );
        } catch {
          continue;
        }
        if (signal.aborted) return;
        setRex(client);
        run(async () => setSessions(await client.sessions()));
        return;
      }
      if (!signal.aborted) lost();
    }
    const timer = setTimeout(() => void connect().catch(lost), 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [target.id, target.host, target.directPort, target.direct, mode]);
  const sessionName = sessions.find((item) => item.id === session)?.label;
  const blockName = blocks.find((item) => item.id === active)?.label;
  const status = (
    <span
      role="status"
      className="inline-flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
    >
      <span
        className={cn(
          'size-2 rounded-full',
          rex
            ? 'bg-status-live'
            : disconnected
              ? 'bg-status-failed'
              : 'bg-status-building motion-safe:animate-pulse',
        )}
      />
      {rex ? 'Connected' : disconnected ? 'Disconnected' : 'Connecting'} ·{' '}
      {route}
    </span>
  );
  if (active && rex) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex shrink-0 items-center gap-3 border-b bg-card px-3 py-2">
          <RexMark className="size-6" />
          <h1 className="flex min-w-0 flex-1 items-center gap-2 font-mono text-xs">
            {target.label}
            <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{sessionName || session.slice(-8)}</span>
            <span className="hidden truncate text-brand sm:inline">
              / {blockName || 'shell'} · {active.slice(-8)}
            </span>
          </h1>
          <div className="hidden sm:flex">{status}</div>
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            title="Leave the shell running in Rex"
          >
            <Unplug /> Detach
          </Button>
        </header>
        <Console rex={rex} id={active} />
      </div>
    );
  }
  return (
    <Page width="reading" className="gap-5">
      <header className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-3">
          <RexMark className="size-11" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">
              Rex Terminal
            </h1>
            {status}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {setTargetId && (
            <Choices<string>
              label="Rex host"
              options={targets.map((item) => item.label)}
              value={target.label}
              onChange={(label) => {
                const next = targets.find((item) => item.label === label);
                if (next) setTargetId(next.id);
              }}
              disabled={busy && !!rex}
            />
          )}
          <Choices<Mode>
            label="Rex connection"
            options={['Auto', 'Direct', 'Server']}
            value={mode}
            onChange={setMode}
            disabled={busy && !!rex}
          />
        </div>
      </header>
      <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/50 px-4 py-3 text-xs text-muted-foreground">
          <Octopus
            className={cn('size-4', !rex && !disconnected && 'ink-swim')}
          />
          <code className="truncate text-foreground">{target.host}</code>
          {rex && (
            <span className="w-full sm:ml-auto sm:w-auto">
              Commands run as the Rex account.
            </span>
          )}
        </div>
        {!rex ? (
          <div className="mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-14 text-center">
            <Cable className="size-7 text-brand" />
            <h2 className="font-semibold">
              {refused
                ? `${target.label} refused the kthx connection`
                : disconnected
                  ? `Could not reach ${target.label}`
                  : `Connecting to ${target.label}…`}
            </h2>
            <p className="text-sm text-muted-foreground">
              {refused
                ? 'Server uses a tagged Tailscale device. Check Rex’s tailnet access settings, or try Direct from your own device.'
                : 'Direct uses this browser’s Tailscale connection. Server connects through kthx. Auto tries Direct first.'}
            </p>
            {disconnected && (
              <Button onClick={retry}>
                <RefreshCw /> Reconnect
              </Button>
            )}
          </div>
        ) : (
          <>
            <form
              className="flex flex-wrap gap-2 border-b p-3 sm:p-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (busy) return;
                run(async () => {
                  const created = await rex.create(command);
                  setCommand('');
                  setSession(created.session);
                  setActive(created.id);
                });
              }}
            >
              <div className="relative min-w-44 flex-1">
                <Terminal className="absolute top-2.5 left-3 size-4 text-brand" />
                <Input
                  className="h-9 bg-background pl-9 font-mono dark:bg-background"
                  aria-label="Command in a new session"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Optional command"
                  disabled={busy}
                  maxLength={4096}
                  value={command}
                  onChange={(event) => setCommand(event.target.value)}
                />
              </div>
              <Button
                className="grow sm:grow-0"
                size="lg"
                disabled={busy}
                type="submit"
              >
                {command.trim() ? (
                  <>
                    <Play /> Run in new session
                  </>
                ) : (
                  <>
                    <Plus /> New session
                  </>
                )}
              </Button>
            </form>
            {error && (
              <p className="px-4 pt-3 text-sm text-status-failed" role="alert">
                {error}
              </p>
            )}
            <div className="grid sm:min-h-72 sm:grid-cols-[2fr_3fr]">
              <section className="min-w-0 space-y-1 border-b bg-muted/30 p-3 sm:border-r sm:border-b-0">
                <div className="flex h-8 items-center gap-2 px-2 text-sm font-semibold">
                  <Layers className="size-4 text-brand" />
                  <h2>Sessions</h2>
                  <span className="font-mono text-xs text-muted-foreground">
                    {sessions.length}
                  </span>
                  <Button
                    className="ml-auto"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Refresh sessions"
                    disabled={busy}
                    onClick={refresh}
                  >
                    <RefreshCw />
                  </Button>
                </div>
                {!sessions.length && (
                  <p className="p-2 text-sm text-muted-foreground">
                    {busy ? 'Loading sessions…' : 'No sessions yet.'}
                  </p>
                )}
                {sessions.map((item) => (
                  <Button
                    key={item.id}
                    className="h-10 w-full justify-start gap-2 aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground"
                    variant="ghost"
                    aria-pressed={session === item.id}
                    disabled={busy}
                    onClick={() => {
                      setBlocks([]);
                      setSession('');
                      run(async () => {
                        setBlocks(await rex.blocks(item.id));
                        setSession(item.id);
                      });
                    }}
                  >
                    <span className="truncate">{item.label || 'Session'}</span>
                    <code className="ml-auto text-xs opacity-75">
                      {item.id.slice(-8)}
                    </code>
                    <ChevronRight />
                  </Button>
                ))}
              </section>
              <section className="min-w-0 space-y-2 p-3">
                <h2 className="flex h-8 items-center gap-2 px-2 text-sm font-semibold">
                  <SquareTerminal className="size-4 text-brand" />
                  Terminal blocks
                </h2>
                {!blocks.length && (
                  <div className="flex flex-col items-center gap-3 px-3 py-10 text-center text-sm text-muted-foreground sm:py-14">
                    <Octopus className={cn('size-8', busy && 'ink-swim')} />
                    {busy
                      ? 'Waiting for Rex…'
                      : session
                        ? 'No terminal blocks in this session.'
                        : sessions.length
                          ? 'Select a session to attach to a shell.'
                          : 'Start a new session to open a shell.'}
                  </div>
                )}
                {blocks.map((item) => (
                  <Button
                    key={item.id}
                    className="h-11 w-full justify-start gap-2 font-mono"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setActive(item.id)}
                  >
                    <Terminal className="text-brand" />
                    <span className="truncate">{item.label || 'Shell'}</span>
                    <code className="ml-auto text-xs text-muted-foreground">
                      {item.id.slice(-8)}
                    </code>
                    <ChevronRight />
                  </Button>
                ))}
              </section>
            </div>
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {rex
          ? 'Detach leaves the shell running in Rex.'
          : 'Switching connections leaves your shells running.'}
      </p>
    </Page>
  );
}
