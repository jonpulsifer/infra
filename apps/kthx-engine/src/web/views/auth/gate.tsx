import { ChevronRight, KeyRound, ShieldCheck, UserPlus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { Principal } from '../../../commands/types.ts';
import {
  CeremonyAbandonedError,
  enrol,
  enrolInvite,
  signIn,
} from '../../auth-client.ts';
import { Roflcopter } from '../../components/roflcopter.tsx';
import { Wordmark } from '../../components/wordmark.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../ui/collapsible.tsx';
import { Field } from '../../ui/field.tsx';

export interface GateProps {
  readonly claimed: boolean;
  readonly gatewayUnlinked?: boolean;
  readonly onSignedIn: (principal: Principal) => void;
}

function readInviteTokenFromUrl(): string | null {
  if (typeof location === 'undefined') return null;
  const hash = location.hash.replace(/^#/, '');
  const hashMatch = /^enrol-invite=(.+)$/.exec(hash);
  if (hashMatch?.[1]) {
    try {
      return decodeURIComponent(hashMatch[1]).trim() || null;
    } catch {
      return null;
    }
  }
  const param = new URLSearchParams(location.search).get('invite')?.trim();
  return param || null;
}

export function Gate({
  claimed,
  gatewayUnlinked = false,
  onSignedIn,
}: GateProps) {
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    readInviteTokenFromUrl(),
  );

  const clearInvite = () => {
    setInviteToken(null);
    if (typeof history !== 'undefined' && typeof location !== 'undefined') {
      const next = location.pathname;
      history.replaceState(null, '', next);
    }
  };

  const handleSignedIn = (principal: Principal) => {
    if (inviteToken !== null) clearInvite();
    onSignedIn(principal);
  };

  return (
    <>
      <Roflcopter />
      <main className="mx-auto flex min-h-dvh w-full max-w-[460px] flex-col justify-center gap-6 px-5 py-12">
        <div className="flex flex-col items-center gap-2 text-center">
          <Wordmark setting="hero" className="text-foreground" />
          <p className="text-sm text-muted-foreground">
            Crew and kthx — chat, apps, and sites in one place.
          </p>
          <Installation />
        </div>
        {inviteToken ? (
          <AcceptInvite
            token={inviteToken}
            onSignedIn={handleSignedIn}
            onCancel={clearInvite}
          />
        ) : claimed ? (
          <SignIn
            gatewayUnlinked={gatewayUnlinked}
            onSignedIn={handleSignedIn}
          />
        ) : (
          <Enrol onSignedIn={handleSignedIn} />
        )}
      </main>
    </>
  );
}

function Installation() {
  const host = typeof location === 'undefined' ? '' : location.host;
  if (host === '') return null;
  return (
    <p className="mt-1 font-mono text-xs text-muted-foreground">
      signing in to {host}
    </p>
  );
}

function useCeremony(onSignedIn: (principal: Principal) => void) {
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = async (
    ceremony: () => Promise<
      | { ok: true; value: { principal: Principal } }
      | { ok: false; failure: { message: string } }
    >,
  ) => {
    setError(null);
    setRunning(true);
    try {
      const result = await ceremony();
      if (result.ok) {
        onSignedIn(result.value.principal);
      } else {
        setError(result.failure.message);
      }
    } catch (cause) {
      setError(
        cause instanceof CeremonyAbandonedError
          ? 'No passkey was offered. Try again, or use a device that has one.'
          : 'Something went wrong reaching this installation.',
      );
    } finally {
      setRunning(false);
    }
  };

  return { error, running, run };
}

function AcceptInvite({
  token,
  onSignedIn,
  onCancel,
}: {
  token: string;
  onSignedIn: (p: Principal) => void;
  onCancel: () => void;
}) {
  const { error, running, run } = useCeremony(onSignedIn);

  return (
    <Card>
      <CardHeader>
        <UserPlus
          aria-hidden="true"
          className="mt-0.5 size-4 text-muted-foreground"
        />
        <div>
          <CardTitle>Accept invite &amp; create a passkey</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Create a passkey on this device to join the household console.
          </p>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Problem>{error}</Problem>
        <Button
          disabled={running}
          onClick={() => void run(() => enrolInvite(token))}
        >
          <KeyRound aria-hidden="true" />
          {running ? 'Waiting for your passkey…' : 'Create passkey & sign in'}
        </Button>
        <Button variant="ghost" size="sm" disabled={running} onClick={onCancel}>
          Sign in with an existing passkey instead
        </Button>
        <Ceremony running={running} />
      </CardContent>
    </Card>
  );
}

function Enrol({ onSignedIn }: { onSignedIn: (p: Principal) => void }) {
  const [token, setToken] = useState('');
  const { error, running, run } = useCeremony(onSignedIn);

  return (
    <Card>
      <CardHeader>
        <ShieldCheck
          aria-hidden="true"
          className="mt-0.5 size-4 text-muted-foreground"
        />
        <div>
          <CardTitle>Claim this installation</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Installation owner only. Use the one-time enrolment token to set up
            your passkey. Household members join with an invite link.
          </p>
        </div>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => enrol(token.trim()));
          }}
        >
          <Field
            name="enrolment-token"
            label="Enrolment token"
            type="password"
            autoComplete="off"
            autoFocus
            value={token}
            placeholder="from KTHX_ENGINE_ENROLMENT_TOKEN"
            onChange={(event) => setToken(event.currentTarget.value)}
          />
          <Problem>{error}</Problem>
          <Button type="submit" disabled={running || token.trim() === ''}>
            <KeyRound aria-hidden="true" />
            {running ? 'Waiting for your passkey…' : 'Enrol a passkey'}
          </Button>
          <Ceremony running={running} />
        </form>
      </CardContent>
    </Card>
  );
}

function SignIn({
  gatewayUnlinked,
  onSignedIn,
}: {
  gatewayUnlinked: boolean;
  onSignedIn: (p: Principal) => void;
}) {
  const [token, setToken] = useState('');
  const { error, running, run } = useCeremony(onSignedIn);

  return (
    <Card>
      <CardHeader>
        <KeyRound
          aria-hidden="true"
          className="mt-0.5 size-4 text-muted-foreground"
        />
        <div>
          <CardTitle>Sign in</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Your passkey is all this needs — there is no password here.
          </p>
          {gatewayUnlinked && (
            <p className="mt-2 text-xs text-muted-foreground">
              This identity cannot sign in here. Use your passkey instead.
            </p>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Problem>{error}</Problem>
        <Button disabled={running} onClick={() => void run(signIn)}>
          {running ? 'Waiting for your passkey…' : 'Continue with a passkey'}
        </Button>
        <Ceremony running={running} />
        <Collapsible className="rounded-md border border-border px-3 py-2">
          <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-1.5 text-left text-xs font-medium text-foreground [&[data-state=open]_svg]:rotate-90">
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 text-muted-foreground transition-transform"
            />
            <span>Recover owner access with a rotated token</span>
          </CollapsibleTrigger>
          <CollapsibleContent forceMount className="data-[state=closed]:hidden">
            <form
              className="mt-3 flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => enrol(token.trim()));
              }}
            >
              <p className="text-xs text-muted-foreground">
                Rotate{' '}
                <code className="font-mono">KTHX_ENGINE_ENROLMENT_TOKEN</code>{' '}
                in this installation&apos;s Secret first. Enrolling with the new
                value replaces the owner&apos;s passkeys and ends the
                owner&apos;s existing sessions.
              </p>
              <Field
                name="recovery-token"
                label="Rotated enrolment token"
                type="password"
                autoComplete="off"
                value={token}
                placeholder="the new KTHX_ENGINE_ENROLMENT_TOKEN"
                onChange={(event) => setToken(event.currentTarget.value)}
              />
              <Button
                type="submit"
                variant="outline"
                disabled={running || token.trim() === ''}
              >
                <ShieldCheck aria-hidden="true" />
                {running
                  ? 'Waiting for your passkey…'
                  : 'Replace owner passkey'}
              </Button>
            </form>
          </CollapsibleContent>
        </Collapsible>
      </CardContent>
    </Card>
  );
}

function Ceremony({ running }: { running: boolean }) {
  return (
    <p
      role="status"
      aria-live="polite"
      className="text-xs text-muted-foreground"
    >
      {running ? 'Waiting for your passkey. Your browser will ask.' : ''}
    </p>
  );
}

function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}
