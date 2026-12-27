import { useEffect, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { useSettingsDraft } from '../settings/drafts.tsx';
import { ApiError, api, personalGithubPresets } from './lib/api.ts';
import type { PersonalGithubSettings } from './lib/types.ts';
import { RepositoryGrants } from './repository-grants.tsx';

const repositoryLimit = 100;

function canWriteActions({
  actionsWriteAllowed,
  checkout,
  repos,
}: PersonalGithubSettings) {
  return (
    actionsWriteAllowed &&
    repos.some(
      ({ repo, preset }) =>
        repo.toLowerCase() === checkout.toLowerCase() &&
        preset === 'contribute',
    )
  );
}

function constrainActions(value: PersonalGithubSettings) {
  return {
    ...value,
    checkoutActionsWrite: value.checkoutActionsWrite && canWriteActions(value),
  };
}

export function PersonalGithub() {
  const [draft, setDraft] = useState<PersonalGithubSettings>();
  const [status, setStatus] = useState<
    'loaded' | 'edited' | 'saved' | 'conflict'
  >('loaded');
  const [busy, setBusy] = useState<'load' | 'save' | null>('load');
  const [error, setError] = useState('');

  async function sync(change?: PersonalGithubSettings, signal?: AbortSignal) {
    setBusy(change ? 'save' : 'load');
    setError('');
    try {
      const next = change
        ? await api.savePersonalGithub(change)
        : await api.personalGithub(signal);
      if (signal?.aborted) return;
      setDraft(constrainActions(next));
      setStatus(change ? 'saved' : 'loaded');
    } catch (error) {
      if (signal?.aborted) return;
      if (change && error instanceof ApiError && error.status === 409) {
        setStatus('conflict');
        setError('Repository grants changed elsewhere. Reload before saving.');
      } else {
        setError(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (!signal?.aborted) setBusy(null);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void sync(undefined, controller.signal);
    return () => controller.abort();
  }, []);

  function edit(next: PersonalGithubSettings) {
    setDraft(constrainActions(next));
    setStatus('edited');
    setError('');
  }

  useSettingsDraft('channels', status === 'edited' || status === 'conflict');
  const locked = busy !== null || status === 'conflict';
  const actionsAvailable = draft && canWriteActions(draft);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Personal chat repositories</CardTitle>
          <p className="text-sm text-muted-foreground">
            Changes apply only to your Personal chat on the next turn. They
            don’t change your checkout or other agents’ access.
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {draft && (
          <>
            <RepositoryGrants
              value={draft.repos}
              onChange={(repos) => edit({ ...draft, repos })}
              busy={locked}
              limit={repositoryLimit}
              allowedPresets={personalGithubPresets}
            />
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1 accent-primary"
                checked={draft.checkoutActionsWrite}
                disabled={locked || !actionsAvailable}
                onChange={(event) =>
                  edit({ ...draft, checkoutActionsWrite: event.target.checked })
                }
              />
              <span>
                Allow GitHub Actions writes on the checkout{' '}
                <code className="break-all">{draft.checkout}</code>
                {!actionsAvailable && (
                  <span className="block text-xs text-muted-foreground">
                    {draft.actionsWriteAllowed
                      ? 'Requires Contribute on the checkout repository.'
                      : 'Actions writes are not available.'}
                  </span>
                )}
              </span>
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {draft && (
            <Button
              type="button"
              size="sm"
              disabled={
                locked ||
                status !== 'edited' ||
                draft.repos.length > repositoryLimit
              }
              onClick={() => void sync(draft)}
            >
              {busy === 'save' ? 'Saving…' : 'Save repository grants'}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void sync()}
          >
            {busy === 'load'
              ? 'Loading…'
              : status === 'conflict' || status === 'edited'
                ? 'Reload and discard draft'
                : 'Reload grants'}
          </Button>
          {status === 'saved' && !busy && !error && (
            <p role="status" className="text-sm text-muted-foreground">
              Repository grants saved.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
