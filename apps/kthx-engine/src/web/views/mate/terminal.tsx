import {
  connectRex,
  REX_PROTOCOL,
  type Rex,
  type Target,
} from '@repo/rex-client';
import {
  Cable,
  Play,
  Plus,
  RefreshCw,
  SquareTerminal,
  Unplug,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent } from '../../ui/card.tsx';
import { Input } from '../../ui/input.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { useSessionSnapshot } from './lib/sessions-store.ts';

type Mode = 'Auto' | 'Direct' | 'Server';

type TargetName = 'Rex' | 'Tallboy';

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
      className="flex gap-1 rounded-lg border p-0.5"
    >
      {options.map((item) => (
        <Button
          key={item}
          size="sm"
          aria-pressed={item === value}
          variant={item === value ? 'secondary' : 'ghost'}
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
      let previous = '';
      let reading = false;
      let dirty = false;
      let delay = 80;
      const refresh = async () => {
        if (!live) return;
        clearTimeout(timer);
        if (reading) {
          dirty = true;
          return;
        }
        reading = true;
        const screen = await rex.screen(id);
        if (!live) return;
        reading = false;
        if (screen !== previous) {
          previous = screen;
          term.write(`\x1bc${screen}`);
          delay = 80;
        } else delay = Math.min(1000, delay * 1.5);
        timer = setTimeout(update, dirty ? 0 : document.hidden ? 3000 : delay);
        dirty = false;
      };
      const update = () => void refresh().catch(fail);
      const { term, dispose } = await terminal(element.current, {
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
        if (live && cols > 0 && rows > 0)
          void rex.resize(id, cols, rows).then(update, fail);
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
        className="h-[calc(100dvh-14rem)] min-h-64 w-full min-w-0"
      />
    </>
  );
}

export function TerminalScreen({ admin }: { admin: boolean }) {
  const { me, web } = useSessionSnapshot();
  const [target, setTarget] = useState<TargetName>('Rex');
  const [mode, setMode] = useState<Mode>('Auto');
  const [attempt, retry] = useState(0);
  if (!me && web === 'loading') return <Page>Checking terminal access…</Page>;
  if (!admin || !me?.canManageAgents || !me.person.superAdmin || !me.rexHost)
    return (
      <Page>Terminal requires a configured Rex server and owner access.</Page>
    );
  const host = target === 'Tallboy' ? me.rexTallboyHost : me.rexHost;
  if (!host) return <Page>Tallboy is not configured.</Page>;
  return (
    <RexWorkspace
      key={`${host}:${attempt}:${mode}`}
      host={host}
      target={target}
      setTarget={me.rexTallboyHost ? setTarget : undefined}
      mode={mode}
      setMode={setMode}
      retry={() => retry(attempt + 1)}
    />
  );
}

function RexWorkspace({
  host,
  target,
  setTarget,
  mode,
  setMode,
  retry,
}: {
  host: string;
  target: TargetName;
  setTarget?: (value: TargetName) => void;
  mode: Mode;
  setMode: (m: Mode) => void;
  retry: () => void;
}) {
  const [rex, setRex] = useState<Rex | null>(null);
  const [route, setRoute] = useState<Mode>(
    mode === 'Server' ? 'Server' : 'Direct',
  );
  const [disconnected, setDisconnected] = useState(false);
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
      const routes: Mode[] = mode === 'Auto' ? ['Direct', 'Server'] : [mode];
      for (const transport of routes) {
        if (signal.aborted) return;
        setRoute(transport);
        const direct = transport === 'Direct';
        const endpoint = direct
          ? `wss://${host}/api/control`
          : target === 'Tallboy'
            ? '/api/mate/rex/tallboy'
            : '/api/mate/rex';
        const client = await connectRex(
          new WebSocket(endpoint, REX_PROTOCOL),
          direct && mode === 'Auto' ? 4000 : 15000,
          signal,
          lost,
        ).catch(() => null);
        if (!client) continue;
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
  }, [host, mode, target]);
  const sessionName = sessions.find((target) => target.id === session)?.label;
  return (
    <Page width={active ? 'wide' : 'reading'}>
      <PageHeader
        eyebrow="Rex"
        title="Terminal"
        description={
          active
            ? `${target} · ${sessionName || session.slice(-8)} · ${active.slice(-8)} · ${route}`
            : rex
              ? `${route} · ${host} · Commands run as the Rex account.`
              : disconnected
                ? 'Could not reach Rex.'
                : `Connecting · ${route}…`
        }
        actions={
          active && rex ? (
            <Button variant="outline" onClick={refresh}>
              <Unplug />
              Detach
            </Button>
          ) : (
            <div className="flex flex-wrap gap-3">
              {setTarget && (
                <Choices<TargetName>
                  label="Rex host"
                  options={['Rex', 'Tallboy']}
                  value={target}
                  onChange={setTarget}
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
          )
        }
      />
      {!rex ? (
        <Card>
          <CardContent className="space-y-4 py-5 text-sm">
            <h2 className="font-semibold">{host}</h2>
            <p>
              Direct uses this browser’s Tailscale connection. Server connects
              through kthx. Auto tries Direct first.
            </p>
            {disconnected && (
              <>
                <p>
                  Check that Rex is online and allows this console. Switching
                  connections leaves your shells running.
                </p>
                <Button onClick={retry}>
                  <Cable />
                  Reconnect
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      ) : active ? (
        <Console rex={rex} id={active} />
      ) : (
        <>
          {error && <p role="alert">{error}</p>}
          <form
            className="flex flex-wrap gap-2"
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
            <Input
              className="min-w-48 flex-1 font-mono"
              aria-label="Command in a new session"
              autoComplete="off"
              spellCheck={false}
              placeholder="Optional command in a new shell"
              disabled={busy}
              maxLength={4096}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
            />
            <Button disabled={busy} type="submit">
              {command.trim() ? (
                <>
                  <Play />
                  Run in new session
                </>
              ) : (
                <>
                  <Plus />
                  New session
                </>
              )}
            </Button>
          </form>
          <div className="grid gap-4 sm:grid-cols-2">
            <Card>
              <CardContent className="space-y-2 py-4">
                <div className="flex items-center justify-between">
                  <h2 className="font-semibold">Sessions</h2>
                  <Button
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
                  <p className="text-sm text-muted-foreground">
                    No sessions yet.
                  </p>
                )}
                {sessions.map((target) => (
                  <Button
                    key={target.id}
                    className="w-full justify-between"
                    variant={session === target.id ? 'secondary' : 'ghost'}
                    disabled={busy}
                    onClick={() => {
                      setBlocks([]);
                      setSession('');
                      run(async () => {
                        setBlocks(await rex.blocks(target.id));
                        setSession(target.id);
                      });
                    }}
                  >
                    <span className="truncate">
                      {target.label || 'Session'}
                    </span>
                    <code>{target.id.slice(-8)}</code>
                  </Button>
                ))}
              </CardContent>
            </Card>
            <Card>
              <CardContent className="space-y-2 py-4">
                <h2 className="font-semibold">Terminal blocks</h2>
                {!blocks.length && (
                  <p className="text-sm text-muted-foreground">
                    {session
                      ? 'No terminal blocks in this session.'
                      : 'Select a session to attach to a shell.'}
                  </p>
                )}
                {blocks.map((target) => (
                  <Button
                    key={target.id}
                    className="w-full justify-start"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setActive(target.id)}
                  >
                    <SquareTerminal />
                    <span className="truncate">{target.label || 'Shell'}</span>
                    <code className="ml-auto">{target.id.slice(-8)}</code>
                  </Button>
                ))}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </Page>
  );
}
