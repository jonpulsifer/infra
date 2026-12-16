import { Grid2X2, Plug, Unplug } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import boot from '../../../../keybow/boot.py' with { type: 'text' };
import code from '../../../../keybow/code.py' with { type: 'text' };
import { Button } from '../../ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../../ui/dialog.tsx';
import { SidebarMenuButton } from '../../ui/sidebar.tsx';
import { cn } from '../../ui/utils.ts';
import {
  type Binding,
  colors,
  type Deck,
  decks,
  defaults,
  keyFor,
  ledFrame,
  restore,
  shortcuts,
} from './lib/helm.ts';
import { runHelm, serialAPI } from './lib/helm-serial.ts';
import { useSessionSnapshot } from './lib/sessions-store.ts';

export function Helm({
  person,
  onNavigate,
}: {
  person: string;
  onNavigate: (path: string) => void;
}) {
  const storage = `mate.helm.v1.${person}`;
  const sessions = useSessionSnapshot();
  const [layout, setLayout] = useState(() => {
    try {
      return restore(localStorage.getItem(storage));
    } catch {
      return defaults();
    }
  });
  const [deck, setDeck] = useState<Deck>('Crew');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [status, setStatus] = useState<'Virtual' | 'Connecting' | 'Connected'>(
    'Virtual',
  );
  const [error, setError] = useState('');
  const [volatile, setVolatile] = useState(false);
  const link = useRef<AbortController | null>(null);
  const drag = useRef<number | null>(null);
  const bindings = layout[deck];
  const binding = bindings[index]!;
  const available = sessions.threads.filter(
    (t) => (t.source ? sessions.external : sessions.web) === 'ready',
  );
  const keys = bindings.map((b) => keyFor(b, available));
  const selected = keys[index]!;
  const next = deck === 'Crew' ? 'Platform' : 'Crew';

  function save(updated: Binding[]) {
    const value = { ...layout, [deck]: updated };
    setLayout(value);
    try {
      localStorage.setItem(storage, JSON.stringify(value));
      setVolatile(false);
    } catch {
      setVolatile(true);
    }
  }
  function change(patch: Partial<Binding>) {
    save(bindings.map((b, i) => (i === index ? { ...b, ...patch } : b)));
  }
  function activate(i: number) {
    const action = keys[i]?.action;
    if (!action || action === 'helm') {
      setOpen(true);
      setIndex(i);
    } else if (action === 'switch') setDeck(next);
    else {
      setOpen(false);
      onNavigate(action);
    }
  }
  const current = useRef({ frame: '', press: (_i: number) => {} });
  useEffect(() => {
    current.current = {
      frame: ledFrame(keys),
      press(i) {
        if (open) setIndex(i);
        else activate(i);
      },
    };
  });
  useEffect(
    () => () => {
      link.current?.abort();
      link.current = null;
    },
    [],
  );

  async function connect() {
    const api = serialAPI();
    if (!api || link.current) return;
    setError('');
    const controller = new AbortController();
    link.current = controller;
    setStatus('Connecting');
    try {
      const port = await api.requestPort();
      await runHelm(port, controller.signal, {
        ready: () => setStatus('Connected'),
        frame: () => (document.hidden ? null : current.current.frame),
        press: (i) => {
          if (!document.hidden) current.current.press(i);
        },
      });
    } catch (reason) {
      if (
        !controller.signal.aborted &&
        !(reason instanceof DOMException && reason.name === 'NotFoundError')
      ) {
        setError(
          reason instanceof Error
            ? reason.message
            : 'Could not open the serial port.',
        );
        setOpen(true);
      }
    } finally {
      if (link.current === controller) {
        link.current = null;
        setStatus('Virtual');
      }
    }
  }

  return (
    <>
      <SidebarMenuButton
        aria-label="Helm"
        tooltip="Helm"
        icon={
          <Grid2X2
            className={cn(
              'size-4',
              status === 'Connected' && 'text-status-live',
            )}
          />
        }
        onClick={() => setOpen(true)}
      >
        Helm
      </SidebarMenuButton>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && (
          <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
            <div className="flex items-center gap-3">
              <DialogTitle>Crew Helm</DialogTitle>
              <span
                role="status"
                className="rounded-full bg-muted px-2 py-1 font-mono text-xs"
              >
                {status}
              </span>
            </div>
            <DialogDescription>
              Select a key to assign it or drag to swap. With Helm open,
              physical keys select instead of launching.
            </DialogDescription>
            <div className="flex flex-wrap items-center gap-1">
              {decks.map((name) => (
                <Button
                  key={name}
                  aria-pressed={deck === name}
                  variant={deck === name ? 'secondary' : 'ghost'}
                  onClick={() => setDeck(name)}
                >
                  {name}
                </Button>
              ))}
              <div className="ml-auto">
                {status === 'Virtual' ? (
                  <Button onClick={connect} disabled={!serialAPI()}>
                    <Plug /> Connect Keybow
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => link.current?.abort()}
                  >
                    <Unplug /> Disconnect
                  </Button>
                )}
              </div>
            </div>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {volatile && (
              <p role="alert">
                Storage unavailable. Edits last until you reload.
              </p>
            )}
            <div className="grid min-w-0 items-start gap-5 sm:grid-cols-[1.4fr_1fr]">
              <div className="grid grid-cols-4 gap-2 rounded-2xl border border-white/10 bg-[#0e0d16] p-3 shadow-inner">
                {keys.map((key, i) => {
                  const color = key.action ? key.color : '#a09cb2';
                  return (
                    <button
                      type="button"
                      key={i}
                      draggable
                      aria-pressed={index === i}
                      title={`${key.label} · ${key.detail}`}
                      onClick={() => setIndex(i)}
                      onDragStart={(event) => {
                        drag.current = i;
                        event.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragEnd={() => {
                        drag.current = null;
                      }}
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        const from = drag.current;
                        if (from === null) return;
                        drag.current = null;
                        const swapped = bindings.slice();
                        swapped[i] = bindings[from]!;
                        swapped[from] = bindings[i]!;
                        save(swapped);
                        setIndex(i);
                      }}
                      style={{
                        color,
                        borderColor: color,
                        boxShadow: `inset 0 -4px 0 ${color}45, 0 0 11px ${color}28`,
                        background: `linear-gradient(145deg,${color}25,#1c1b26)`,
                      }}
                      className={cn(
                        'flex aspect-square min-w-0 cursor-pointer flex-col justify-between rounded-xl border p-2 pb-3 text-left hover:brightness-125',
                        index === i &&
                          'outline-2 outline-offset-2 outline-white',
                      )}
                    >
                      <span className="flex items-center justify-between font-mono text-[11px]">
                        {String(i + 1).padStart(2, '0')}{' '}
                        <span
                          className={cn(
                            'size-2 rounded-full bg-current',
                            key.pulse && 'motion-safe:animate-pulse',
                          )}
                        />
                      </span>
                      <span className="w-full truncate text-[11px] font-semibold sm:text-xs">
                        {key.label}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div className="grid min-w-0 gap-4">
                <div>
                  <p className="font-mono text-xs uppercase tracking-widest text-muted-foreground">
                    Key {String(index + 1).padStart(2, '0')} · {selected.detail}
                  </p>
                  <p
                    className="mt-1 truncate font-medium"
                    title={selected.label}
                  >
                    {selected.label}
                  </p>
                </div>
                <label className="grid min-w-0 gap-1 text-sm">
                  Action
                  <select
                    className="min-w-0 w-full truncate rounded-md border bg-background p-2"
                    value={binding.action}
                    onChange={(e) => change({ action: e.target.value })}
                  >
                    {binding.action && !selected.action && (
                      <option disabled value={binding.action}>
                        Unavailable
                      </option>
                    )}
                    <optgroup label="Shortcuts">
                      {shortcuts.map(([label, value]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Pin a session">
                      {available.map((thread) => (
                        <option key={thread.id} value={`thread:${thread.id}`}>
                          {thread.title || 'Untitled session'}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
                <fieldset>
                  <legend className="mb-2 text-sm">Base colour</legend>
                  <div className="flex flex-wrap gap-2">
                    {colors.map((color) => (
                      <button
                        type="button"
                        key={color}
                        onClick={() => change({ color })}
                        aria-label={`Colour ${color}`}
                        aria-pressed={binding.color === color}
                        style={{ backgroundColor: color }}
                        className="size-6 rounded-full border border-black/20 aria-pressed:outline-2 aria-pressed:outline-offset-2"
                      />
                    ))}
                  </div>
                </fieldset>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={binding.pulse}
                    onChange={(e) => change({ pulse: e.target.checked })}
                  />
                  Pulse
                </label>
                <p className="text-xs text-muted-foreground">
                  Session status overrides the base light: blue running, amber
                  queued, pink on call, grey closed.
                </p>
                <Button
                  variant="outline"
                  disabled={!selected.action || selected.action === 'helm'}
                  onClick={() => activate(index)}
                >
                  {selected.action === 'switch'
                    ? `Switch to ${next}`
                    : 'Launch key'}
                </Button>
              </div>
            </div>
            <details className="min-w-0 border-t pt-3 text-sm text-muted-foreground">
              <summary className="cursor-pointer">
                Keybow 2040 setup · USB at the top
              </summary>
              <p className="my-2">
                Back up CIRCUITPY first. Install CircuitPython, PMK and the LED
                driver using the{' '}
                <a
                  className="underline"
                  href="https://docs.kthx.dev/runbooks/connect-crew-helm/"
                  target="_blank"
                  rel="noreferrer"
                >
                  setup guide
                </a>
                . Copy both files to CIRCUITPY and reconnect USB.
              </p>
              {(
                [
                  ['boot.py', boot],
                  ['code.py', code],
                ] as const
              ).map(([name, source]) => (
                <a
                  key={name}
                  download={name}
                  className="mr-4 underline"
                  href={`data:text/plain;charset=utf-8,${encodeURIComponent(source)}`}
                >
                  {name}
                </a>
              ))}
            </details>
            <p className="text-xs text-muted-foreground">
              {!serialAPI()
                ? 'Web Serial needs desktop Chrome or Edge over HTTPS. '
                : ''}
              Layouts save in this browser. Keep the console tab visible for
              live keys.
            </p>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
