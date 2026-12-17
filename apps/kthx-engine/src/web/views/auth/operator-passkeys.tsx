import { useEffect, useState } from 'react';
import type { CredentialSettings } from '../../../auth/credential-admin.ts';
import {
  addPasskey,
  readCredentialSettings,
  removePasskey,
} from '../../auth-client.ts';
import { Button } from '../../ui/button.tsx';

export function OperatorPasskeys() {
  const [settings, setSettings] = useState<CredentialSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void readCredentialSettings()
      .then((result) => {
        if (!active) return;
        if (result.ok) setSettings(result.value);
        else setError(result.failure.message);
      })
      .catch(() => {
        if (active) setError('Could not load passkeys. Reload to try again.');
      });
    return () => {
      active = false;
    };
  }, []);

  const update = async (credentialId?: string) => {
    if (settings === null || busy) return;
    if (
      credentialId !== undefined &&
      !window.confirm('Remove this passkey from the owner account?')
    )
      return;
    setBusy(true);
    setError(null);
    try {
      if (credentialId === undefined) {
        const result = await addPasskey();
        if (result.ok)
          setSettings({
            ...settings,
            passkeys: [...settings.passkeys, result.value],
          });
        else setError(result.failure.message);
      } else {
        const result = await removePasskey(credentialId);
        if (result.ok)
          setSettings({
            ...settings,
            passkeys: settings.passkeys.filter(
              (key) => key.credentialId !== credentialId,
            ),
          });
        else setError(result.failure.message);
      }
    } catch (cause) {
      setError(
        cause instanceof DOMException && cause.name === 'NotAllowedError'
          ? 'Passkey verification was cancelled or timed out.'
          : 'Could not complete the passkey change. Reload to check the current list.',
      );
    } finally {
      setBusy(false);
    }
  };

  const onPasskeyOrigin =
    settings !== null &&
    typeof location !== 'undefined' &&
    location.origin === settings.passkeyOrigin;

  return (
    <section className="space-y-3" aria-label="Owner passkeys">
      <h2 className="text-2xl font-semibold tracking-tight">Owner passkeys</h2>
      <p className="text-sm text-muted-foreground">
        Sign in to the public console as the same owner without Tailscale.
        Passkeys do not grant a separate role. Changes require an existing
        passkey.
      </p>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {settings === null ? (
        error === null && (
          <p role="status" className="text-sm">
            Loading passkeys…
          </p>
        )
      ) : (
        <>
          {settings.passkeys.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No passkeys enrolled. Set up your first passkey with the enrolment
              token at the public sign-in screen.
            </p>
          ) : (
            <ul className="divide-y divide-border border-y border-border">
              {settings.passkeys.map((key) => (
                <li
                  key={key.credentialId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="text-sm">
                    <p className="font-mono" title={key.credentialId}>
                      Passkey …{key.credentialId.slice(-12)}
                    </p>
                    <p className="text-muted-foreground">
                      Added {new Date(key.createdAt).toLocaleDateString()} ·
                      Last used{' '}
                      {key.lastUsedAt === null
                        ? 'never'
                        : new Date(key.lastUsedAt).toLocaleDateString()}
                    </p>
                  </div>
                  {onPasskeyOrigin && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || settings.passkeys.length === 1}
                      onClick={() => void update(key.credentialId)}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {!onPasskeyOrigin ? (
            <Button asChild variant="outline">
              <a
                href={
                  new URL(
                    settings.passkeys.length === 0 ? '/' : '/settings/identity',
                    settings.passkeyOrigin,
                  ).href
                }
              >
                Open public console
              </a>
            </Button>
          ) : settings.passkeys.length > 0 ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void update()}
            >
              Add passkey
            </Button>
          ) : null}
          {onPasskeyOrigin && settings.passkeys.length === 1 && (
            <p className="text-sm text-muted-foreground">
              Add another passkey before removing this one.
            </p>
          )}
          {busy && (
            <p role="status" className="text-sm text-muted-foreground">
              Follow your browser’s passkey prompts.
            </p>
          )}
        </>
      )}
    </section>
  );
}
