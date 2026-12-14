import {
  Cable,
  Play,
  Plus,
  RefreshCw,
  SquareTerminal,
  Unplug,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { readSession } from '../../auth-client.ts';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Input } from '../../ui/input.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { useSessionSnapshot } from './lib/sessions-store.ts';

type Target = { id: string; label: string };

function send(socket: WebSocket, message: object) {
  if (socket.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify(message));
}

function Console({ socket, id }: { socket: WebSocket; id: string }) {
  const element = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    let stop = () => {};
    void import('@wterm/dom')
      .then(async ({ WTerm }) => {
        if (!live || !element.current) return;
        let timer: ReturnType<typeof setTimeout>;
        let pending = false;
        let delay = 80;
        const refresh = () => {
          clearTimeout(timer);
          if (!pending && live) {
            pending = true;
            send(socket, { type: 'read', id });
          }
        };
        const resize = (columns: number, rows: number) => {
          send(socket, { type: 'resize', id, columns, rows });
          refresh();
        };
        const term = new WTerm(element.current, {
          webmcp: false,
          onData(data) {
            if (
              data.length > 16384 ||
              (data.length > 10000 &&
                new Blob([JSON.stringify(data)]).size > 60000)
            ) {
              socket.close(4001, 'Paste too large');
              return;
            }
            send(socket, { type: 'input', id, data });
            delay = 60;
            refresh();
          },
        });
        function display(event: MessageEvent) {
          const msg = JSON.parse(event.data);
          if (msg.type !== 'screen' || msg.id !== id) return;
          pending = false;
          if (msg.content !== null) {
            term.write(`\x1bc${msg.content}`);
            delay = 80;
          } else delay = Math.min(delay * 1.5, 1000);
          timer = setTimeout(refresh, document.hidden ? 3000 : delay);
        }
        stop = () => {
          clearTimeout(timer);
          socket.removeEventListener('message', display);
          send(socket, { type: 'detach' });
          term.destroy();
        };
        await term.init();
        if (!live) return;
        socket.addEventListener('message', display);
        send(socket, { type: 'attach', id });
        term.onResize = resize;
        resize(term.cols, term.rows);
        term.focus();
      })
      .catch(() => {
        if (live) socket.close(4002, 'Terminal unavailable');
      });
    return () => {
      live = false;
      stop();
    };
  }, [socket, id]);
  return (
    <div
      role="group"
      aria-label="Rex terminal"
      ref={element}
      className="h-[calc(100dvh-14rem)] min-h-64 w-full min-w-0"
    />
  );
}

export function TerminalScreen({ admin }: { admin: boolean }) {
  const { me, web } = useSessionSnapshot();
  if (!me && web === 'loading') return <Page>Checking terminal access…</Page>;
  if (!admin || !me?.canManageAgents || !me.person.superAdmin)
    return <Page>Terminal requires operator super admin access.</Page>;
  return <RexWorkspace key={me.person.id} />;
}

function RexWorkspace() {
  const [socket, setSocket] = useState<WebSocket | null>(null);
  const [status, setStatus] = useState('Connecting…');
  const [attempt, retry] = useState(0);
  const [sessions, setSessions] = useState<Target[]>([]);
  const [blocks, setBlocks] = useState<Target[]>([]);
  const [session, setSession] = useState('');
  const [active, setActive] = useState('');
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [origin, setOrigin] = useState('');
  useEffect(() => {
    void readSession()
      .then(({ ownerSignInUrl }) => {
        if (ownerSignInUrl) setOrigin(new URL(ownerSignInUrl).origin);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    let close = () => {};
    const connect = setTimeout(() => {
      const ws = new WebSocket('/api/mate/rex');
      ws.onmessage = ({ data }) => {
        const msg = JSON.parse(data);
        switch (msg.type) {
          case 'ready':
            setSocket(ws);
            send(ws, { type: 'list' });
            break;
          case 'sessions':
            setSessions(msg.sessions);
            break;
          case 'blocks':
            setSession(msg.session);
            setBlocks(msg.blocks);
            break;
          case 'created':
            setCommand('');
            setBusy(false);
            setSession(msg.session);
            setActive(msg.id);
            break;
          case 'error':
            setBusy(false);
            setActive('');
            setBlocks([]);
            setSession('');
            setError(
              'Rex could not complete the request. Refresh the sessions before retrying.',
            );
            break;
        }
      };
      ws.onclose = ({ code }) => {
        setSocket(null);
        setActive('');
        setBusy(false);
        setSession('');
        setBlocks([]);
        setSessions([]);
        setCommand('');
        setError('');
        setStatus(
          code === 4409
            ? 'Terminal is open in another tab.'
            : code === 4404
              ? 'Rex is offline.'
              : code === 4001
                ? 'Paste too large. Reconnect and paste a smaller selection.'
                : code === 4002
                  ? 'Could not load wterm.'
                  : 'Connection lost. Check your sign-in and Rex host.',
        );
      };
      close = () => {
        ws.onclose = null;
        ws.onmessage = null;
        ws.close();
      };
    }, 0);
    return () => {
      clearTimeout(connect);
      close();
    };
  }, [attempt]);
  const setup = `kthx rex ${origin || 'https://kthx.<your-tailnet>.ts.net'}`;
  const sessionName = sessions.find((target) => target.id === session)?.label;
  return (
    <Page width={active ? 'wide' : 'reading'}>
      <PageHeader
        eyebrow="Rex"
        title="Terminal"
        description={
          active
            ? `${sessionName || session.slice(-8)} · ${active.slice(-8)}`
            : socket
              ? 'Connected · Commands run as the Rex account.'
              : status
        }
        actions={
          active && socket ? (
            <Button
              variant="outline"
              onClick={() => {
                setActive('');
                setSession('');
                setBlocks([]);
                send(socket, { type: 'list' });
              }}
            >
              <Unplug />
              Detach
            </Button>
          ) : null
        }
      />
      {!socket ? (
        <Card>
          <CardContent className="space-y-4 py-5 text-sm">
            <h2 className="font-semibold">Connect your Rex host</h2>
            <p>
              Run this with the latest kthx CLI on a tailnet device that can
              reach Rex. Confirm the address and keep the command running.
            </p>
            <div className="flex items-center justify-between gap-2 rounded-md bg-muted p-3">
              <code className="break-all">{setup}</code>
              {origin && (
                <CopyButton value={setup} label="connection command" />
              )}
            </div>
            <p className="text-muted-foreground">
              This gives your kthx account full control of Rex. Press Ctrl+C on
              the host to disconnect. Sessions stay in Rex.
            </p>
            <Button
              disabled={status === 'Connecting…'}
              onClick={() => {
                setStatus('Connecting…');
                retry(attempt + 1);
              }}
            >
              <Cable />
              Connect
            </Button>
          </CardContent>
        </Card>
      ) : active ? (
        <Console socket={socket} id={active} />
      ) : (
        <>
          {error && <p role="alert">{error}</p>}
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              setError('');
              setBusy(true);
              send(socket, { type: 'create', command });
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
                    onClick={() => {
                      setError('');
                      setSession('');
                      setBlocks([]);
                      send(socket, { type: 'list' });
                    }}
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
                      setError('');
                      send(socket, { type: 'blocks', id: target.id });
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
