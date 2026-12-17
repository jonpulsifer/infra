import { useEffect, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import {
  api,
  type RepoSourceInput,
  type RepoSourceSnapshot,
} from './lib/api.ts';

type Draft = Omit<RepoSourceInput, 'skills'> & {
  key: number;
  skillPaths: string;
};
let nextKey = 0;

export function RepositorySources() {
  const [saved, setSaved] = useState<RepoSourceSnapshot>();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  function apply(snapshot: RepoSourceSnapshot) {
    setSaved(snapshot);
    setDrafts(
      snapshot.pins.map(({ skills, repositoryId: _, ...pin }) => ({
        ...pin,
        key: nextKey++,
        skillPaths: skills.join('\n'),
      })),
    );
  }
  async function load() {
    setBusy(true);
    setMessage('');
    try {
      apply(await api.repoSources());
    } catch (error) {
      setMessage(
        String(
          error instanceof Error
            ? error.message
            : 'Could not load repository sources.',
        ),
      );
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function save() {
    if (!saved) return;
    setBusy(true);
    setMessage('');
    try {
      apply(
        await api.saveRepoSources(
          saved.version,
          drafts.map(({ key: _, skillPaths, ...pin }) => ({
            ...pin,
            repo: pin.repo.trim().toLowerCase(),
            base: pin.base.trim(),
            revision: pin.revision.trim().toLowerCase(),
            skills: skillPaths
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean),
          })),
        ),
      );
      setMessage('Repository sources saved.');
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : 'Could not save repository sources.',
      );
    } finally {
      setBusy(false);
    }
  }
  function update(key: number, patch: Partial<Draft>) {
    setDrafts((rows) =>
      rows.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  }
  return (
    <details className="border-t p-4">
      <summary className="cursor-pointer text-sm font-semibold">
        GitHub repository trust
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        Trust only reviewed documents at a full commit SHA on the specified base
        branch. This does not grant repository access. Skills are off unless
        explicitly listed; only Markdown with an explicit empty resources list
        is accepted.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {drafts.map((row, i) => (
          <fieldset
            className="my-3 grid gap-2 rounded border p-3"
            key={row.key}
            disabled={busy}
          >
            <legend className="text-xs">Repository {i + 1}</legend>
            <label
              className="grid gap-1 text-xs"
              htmlFor={`repo-source-repo-${row.key}`}
            >
              Repository (owner/repo)
              <Input
                id={`repo-source-repo-${row.key}`}
                required
                value={row.repo}
                onChange={(e) => update(row.key, { repo: e.target.value })}
              />
            </label>
            <label
              className="grid gap-1 text-xs"
              htmlFor={`repo-source-base-${row.key}`}
            >
              Trusted base branch
              <Input
                id={`repo-source-base-${row.key}`}
                required
                value={row.base}
                onChange={(e) => update(row.key, { base: e.target.value })}
              />
            </label>
            <label
              className="grid gap-1 text-xs"
              htmlFor={`repo-source-revision-${row.key}`}
            >
              Full commit SHA
              <Input
                id={`repo-source-revision-${row.key}`}
                required
                pattern="[0-9a-fA-F]{40}"
                value={row.revision}
                onChange={(e) => update(row.key, { revision: e.target.value })}
              />
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={row.agents}
                onChange={(e) => update(row.key, { agents: e.target.checked })}
              />{' '}
              Trust root AGENTS.md
            </label>
            <label className="grid gap-1 text-xs">
              Opt-in skill paths (one SKILL.md path per line)
              <textarea
                className="rounded-md border bg-background p-2"
                rows={2}
                value={row.skillPaths}
                onChange={(e) =>
                  update(row.key, { skillPaths: e.target.value })
                }
              />
            </label>
            <Button
              className="justify-self-start"
              type="button"
              variant="outline"
              onClick={() =>
                setDrafts((rows) => rows.filter(({ key }) => key !== row.key))
              }
            >
              Remove pin
            </Button>
          </fieldset>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy || !saved || drafts.length >= 12}
            type="button"
            variant="outline"
            onClick={() =>
              setDrafts((rows) => [
                ...rows,
                {
                  key: nextKey++,
                  repo: '',
                  base: '',
                  revision: '',
                  agents: false,
                  skillPaths: '',
                },
              ])
            }
          >
            Add pin
          </Button>
          <Button disabled={busy || !saved} type="submit">
            Save trust
          </Button>
          <Button
            disabled={busy}
            type="button"
            variant="outline"
            onClick={() => void load()}
          >
            Reload saved pins
          </Button>
        </div>
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {busy ? 'Checking repository sources…' : message}
        </p>
      </form>
    </details>
  );
}
