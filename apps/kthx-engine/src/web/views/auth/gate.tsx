import { ChevronRight, KeyRound, ShieldCheck } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { Principal } from '../../../commands/types.ts';
import { CeremonyAbandonedError, enrol, signIn } from '../../auth-client.ts';
import { Octopus } from '../../components/identity.tsx';
import { Roflcopter } from '../../components/roflcopter.tsx';
import { Wordmark } from '../../components/wordmark.tsx';
import { isCrewHost } from '../../crew.ts';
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
  readonly ownerSignInUrl?: string;
  readonly localPasskey?: boolean;
  readonly crewSignIn?: boolean;
  readonly onSignedIn: (principal: Principal) => void;
}

export function Gate({
  claimed,
  gatewayUnlinked = false,
  ownerSignInUrl,
  localPasskey = false,
  crewSignIn = false,
  onSignedIn,
}: GateProps) {
  if (crewSignIn && isCrewHost()) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center gap-5 p-6 text-center">
        <Octopus className="size-16 text-pink-400" />
        <h1 className="text-2xl font-semibold tracking-tight">
          Sign in to Crew
        </h1>
        <p className="text-muted-foreground text-sm">
          Connect to Tailscale with your household account to continue.
        </p>
        <Button onClick={() => location.reload()}>Continue on Tailscale</Button>
      </main>
    );
  }
  const passkey = claimed ? (
    <SignIn gatewayUnlinked={gatewayUnlinked} onSignedIn={onSignedIn} />
  ) : (
    <Enrol onSignedIn={onSignedIn} />
  );
  return (
    <>
      <Roflcopter />
      <main className="mx-auto flex min-h-dvh w-full max-w-[460px] flex-col justify-center gap-6 px-5 py-12">
        <div className="flex flex-col items-center gap-2 text-center">
          <Wordmark setting="hero" className="text-foreground" />
          <p className="text-sm text-muted-foreground">
            Deploy to your own clusters and cloud projects. One button, one
            release.
          </p>
          <Installation />
        </div>
        {crewSignIn || (ownerSignInUrl && (!localPasskey || !claimed)) ? (
          <>
            <Card>
              <CardHeader>
                <CardTitle>Sign in with your household identity</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">
                  Connect to Tailscale with your household account. No passkey
                  or enrolment token is required.
                </p>
                <Button asChild>
                  <a href={crewSignIn ? '/__crew/login' : ownerSignInUrl}>
                    Continue on Tailscale
                  </a>
                </Button>
              </CardContent>
            </Card>
            {!crewSignIn && (
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button variant="ghost" size="sm">
                    {claimed
                      ? 'Use a passkey instead'
                      : 'Set up a fallback passkey (owner only)'}
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="mt-2">
                  {passkey}
                </CollapsibleContent>
              </Collapsible>
            )}
          </>
        ) : (
          passkey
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
            Installation owners only. Use the one-time enrolment token to set up
            an owner passkey. Household members sign in through Tailscale.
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
            Your passkey is all this needs — there is no username here.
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
            <span>Recover with a rotated token</span>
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
                <code className="font-mono">KTHX_ENGINE_ENROLMENT_TOKEN</code>,
                or{' '}
                <code className="font-mono">KTHX_ENGINE_ENROLMENT_TOKEN</code>,
                its old name, in this installation&apos;s Secret first.
                Enrolling with the new value replaces every passkey and ends
                every existing session.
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
                {running ? 'Waiting for your passkey…' : 'Replace the passkey'}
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
