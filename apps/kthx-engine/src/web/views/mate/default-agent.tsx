import * as Popover from '@radix-ui/react-popover';
import { resolveSprite } from '@repo/agent-sprites/recipe';
import { type ReactNode, useState } from 'react';
import { memberView } from '../../impersonation.ts';
import { Button } from '../../ui/button.tsx';
import { AgentMark } from './agent-mark.tsx';
import { GhostFleet } from './ghost-fleet.tsx';
import { ApiError, api } from './lib/api.ts';
import {
  patchPersonalAgent,
  useSessionSnapshot,
} from './lib/sessions-store.ts';
import type { Me } from './lib/types.ts';
import { SpritePicker } from './sprite-picker.tsx';

export function defaultAgent(me: Me) {
  return me.personalProfile?.id ?? me.person.profile;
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
  const [original, setOriginal] = useState(profileLabel(me, id));
  const [name, setName] = useState(original);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const personal = me.personalProfile;
  async function save(run: () => Promise<void>) {
    setBusy(true);
    setStatus('Saving…');
    try {
      await run();
      setStatus('Saved.');
    } catch (error) {
      setStatus(
        error instanceof ApiError && error.status === 409
          ? 'Changed elsewhere. Refresh before renaming.'
          : 'Could not save. Try again.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-3 text-sm">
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
              Name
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
                const current = await api.chatIdentity(false);
                if (current.name !== original)
                  throw new ApiError(409, 'Name changed');
                const result = await api.chatIdentity(false, {
                  ...current,
                  name: name.trim(),
                });
                setOriginal(result.name);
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
type DefaultAgentProps = { label?: boolean; header?: boolean };
function RailAgent({ me, label, header }: DefaultAgentProps & { me: Me }) {
  if (header) return <GhostFleet compact />;
  const id = defaultAgent(me);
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
export function DefaultAgent(props: DefaultAgentProps) {
  const { me } = useSessionSnapshot();
  return me?.profiles ? <RailAgent me={me} {...props} /> : null;
}
