import * as Popover from '@radix-ui/react-popover';
import { resolveSprite } from '@repo/agent-sprites/recipe';
import { type ReactNode, useState, useSyncExternalStore } from 'react';
import { memberView } from '../../impersonation.ts';
import { Button } from '../../ui/button.tsx';
import { AgentMark } from './agent-mark.tsx';
import { api } from './lib/api.ts';
import {
  patchPersonalAgent,
  useSessionSnapshot,
} from './lib/sessions-store.ts';
import type { Me } from './lib/types.ts';
import { SpritePicker } from './sprite-picker.tsx';

const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  window.addEventListener?.('storage', fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener?.('storage', fn);
  };
}
function key(me: Me) {
  return `kthx.default-agent:${me.person.id}`;
}
function read(me: Me) {
  if (memberView) return null;
  try {
    return window.localStorage.getItem(key(me));
  } catch {
    return null;
  }
}
export function useDefaultAgent(me: Me) {
  const id = useSyncExternalStore(
    subscribe,
    () => read(me),
    () => null,
  );
  return id && me.profiles.includes(id)
    ? id
    : (me.personalProfile?.id ?? me.person.profile);
}
export function profileLabel(me: Me, id: string) {
  return id === me.personalProfile?.id
    ? (me.personalProfile.name ?? 'Personal chat')
    : (me.profileNames?.[id] ?? id);
}
export function profileSprite(me: Me, id: string) {
  return id === me.personalProfile?.id
    ? (me.defaultSprite ?? 'inky')
    : me.profileSprites?.[id];
}

function Editor({ me, id }: { me: Me; id: string }) {
  const [name, setName] = useState(profileLabel(me, id));
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const personal = me.personalProfile;
  async function save(run: () => Promise<void>) {
    setBusy(true);
    setStatus('Saving…');
    try {
      await run();
      setStatus('Saved.');
    } catch {
      setStatus('Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-3 text-sm">
      <label className="grid gap-1">
        Default for new chats on this device
        <select
          className="rounded border bg-background p-2"
          value={id}
          disabled={busy}
          onChange={(e) => {
            const next = e.target.value;
            try {
              if (next === personal?.id)
                window.localStorage.removeItem(key(me));
              else if (me.profiles.includes(next))
                window.localStorage.setItem(key(me), next);
              for (const fn of listeners) fn();
            } catch {
              setStatus('Browser storage unavailable.');
            }
          }}
        >
          {Array.from(
            new Set([...(personal ? [personal.id] : []), ...me.profiles]),
          ).map((p) => (
            <option key={p} value={p}>
              {profileLabel(me, p)}
            </option>
          ))}
        </select>
      </label>
      {personal?.id === id ? (
        <>
          <div className="flex items-center gap-3">
            <SpritePicker
              personal
              automatic="inky"
              value={me.defaultSprite ?? undefined}
              disabled={busy}
              onChange={(sprite) =>
                void save(async () => {
                  const result = await api.setDefaultSprite(
                    sprite ? resolveSprite(sprite) : null,
                  );
                  patchPersonalAgent(me, result);
                })
              }
            />
            <label className="grid min-w-0 flex-1 gap-1">
              Agent name
              <input
                className="min-w-0 rounded border bg-background p-2"
                maxLength={64}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setStatus('');
                }}
              />
            </label>
          </div>
          <Button
            disabled={
              busy || !name.trim() || name.trim() === profileLabel(me, id)
            }
            onClick={() =>
              void save(async () => {
                const { soul } = await api.chatIdentity(false);
                const result = await api.chatIdentity(false, {
                  soul,
                  name: name.trim(),
                });
                setName(result.name);
                patchPersonalAgent(me, {
                  personalProfile: { ...personal, name: result.name },
                });
              })
            }
          >
            Save name
          </Button>
        </>
      ) : (
        <p>Shared agent. Only your personal agent can be customized here.</p>
      )}
      <span role="status">{status}</span>
    </div>
  );
}
export function AgentMenu({
  me,
  id,
  children,
}: {
  me: Me;
  id: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (memberView || !id) return <>{children}</>;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={`Default agent: ${profileLabel(me, id)}`}
        className="flex min-w-0 items-center gap-2 rounded-lg hover:bg-sidebar-accent"
      >
        {children}
      </Popover.Trigger>
      {open && (
        <Popover.Portal
          container={
            typeof document === 'undefined' ? undefined : document.body
          }
        >
          <Popover.Content
            aria-label="Default agent"
            collisionPadding={10}
            sideOffset={6}
            className="z-50 w-80 max-w-[calc(100vw-20px)] rounded-xl border bg-popover p-4 text-popover-foreground shadow-lg"
          >
            <Editor key={`${me.person.id}:${id}`} me={me} id={id} />
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}
function RailAgent({ me, label }: { me: Me; label: boolean }) {
  const id = useDefaultAgent(me);
  return (
    <AgentMenu me={me} id={id}>
      <AgentMark name={id} sprite={profileSprite(me, id)} className="size-8" />
      {label && (
        <span className="truncate text-sm font-medium">
          {profileLabel(me, id)}
        </span>
      )}
    </AgentMenu>
  );
}
export function DefaultAgent({ label = false }: { label?: boolean }) {
  const { me } = useSessionSnapshot();
  return me?.profiles ? <RailAgent me={me} label={label} /> : null;
}
