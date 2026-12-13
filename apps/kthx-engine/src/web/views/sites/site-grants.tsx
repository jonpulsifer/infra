import { Plus, Trash2, Users } from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { Input } from '../../ui/input.tsx';
import { api } from '../mate/lib/api.ts';
import type { SiteGrant, SiteGrantRole } from '../mate/lib/types.ts';

export function SiteGrantsView({
  siteName,
  owner = null,
  visibility = null,
  grants,
  loading = false,
  busy = false,
  error = null,
  canEdit = true,
  subjectInput = '',
  roleInput = 'viewer',
  onSubjectInputChange,
  onRoleInputChange,
  onAddGrant,
  onChangeRole,
  onRemoveGrant,
}: {
  readonly siteName: string;
  readonly owner?: string | null;
  readonly visibility?: string | null;
  readonly grants: readonly SiteGrant[] | null;
  readonly loading?: boolean;
  readonly busy?: boolean;
  readonly error?: string | null;
  readonly canEdit?: boolean;
  readonly subjectInput?: string;
  readonly roleInput?: SiteGrantRole;
  readonly onSubjectInputChange?: (value: string) => void;
  readonly onRoleInputChange?: (role: SiteGrantRole) => void;
  readonly onAddGrant?: (subject: string, role: SiteGrantRole) => void;
  readonly onChangeRole?: (subject: string, role: SiteGrantRole) => void;
  readonly onRemoveGrant?: (subject: string) => void;
}) {
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = subjectInput.trim().toLowerCase();
    if (!trimmed) return;
    onAddGrant?.(trimmed, roleInput);
  };

  return (
    <Card>
      <CardHeader>
        <Users
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-brand"
        />
        <div>
          <CardTitle>Access grants</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            People and agents with access to{' '}
            <span className="font-mono">{siteName}</span>
            {owner ? (
              <>
                {' '}
                (owner <span className="font-mono">{owner}</span>
                {visibility ? `, ${visibility}` : ''})
              </>
            ) : null}
            .
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        {loading && grants === null ? (
          <p className="text-sm text-muted-foreground">
            Loading access grants…
          </p>
        ) : grants === null ? null : grants.length > 0 ? (
          <ul className="divide-y divide-border">
            {grants.map((grant) => (
              <li
                key={grant.subject}
                className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0 text-sm"
              >
                <div className="min-w-0">
                  <span className="font-mono text-xs break-all">
                    {grant.subject}
                  </span>
                  <p className="text-xs text-muted-foreground">
                    Granted by{' '}
                    <span className="font-mono">{grant.grantedBy}</span>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  {canEdit && onChangeRole ? (
                    <select
                      aria-label={`Role for ${grant.subject}`}
                      className="rounded-md border border-input bg-background px-2 py-1 text-xs"
                      disabled={busy}
                      value={grant.role}
                      onChange={(event) =>
                        onChangeRole(
                          grant.subject,
                          event.target.value as SiteGrantRole,
                        )
                      }
                    >
                      <option value="viewer">viewer</option>
                      <option value="editor">editor</option>
                      <option value="admin">admin</option>
                    </select>
                  ) : (
                    <Badge tone="idle">{grant.role}</Badge>
                  )}
                  {canEdit && onRemoveGrant ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`Revoke ${grant.subject}`}
                      onClick={() => onRemoveGrant(grant.subject)}
                    >
                      <Trash2 aria-hidden="true" className="size-3.5" />
                      Revoke
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            No explicit grants yet.
          </p>
        )}

        {canEdit && onAddGrant ? (
          <form
            onSubmit={submit}
            className="flex flex-wrap items-center gap-2 pt-2"
          >
            <Input
              aria-label="Principal email or agent identity"
              placeholder="builder-agent@kthx.dev or alice@example.com"
              className="min-w-[14rem] flex-1"
              value={subjectInput}
              disabled={busy}
              onChange={(event) => onSubjectInputChange?.(event.target.value)}
            />
            <select
              aria-label="Grant role"
              className="rounded-md border border-input bg-background px-2.5 py-2 text-sm"
              value={roleInput}
              disabled={busy}
              onChange={(event) =>
                onRoleInputChange?.(event.target.value as SiteGrantRole)
              }
            >
              <option value="viewer">viewer</option>
              <option value="editor">editor</option>
              <option value="admin">admin</option>
            </select>
            <Button type="submit" size="sm" variant="outline" disabled={busy}>
              <Plus aria-hidden="true" className="size-3.5" />
              Grant access
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function SiteGrants({
  siteName,
  isAdmin = true,
  onVisibility,
  refresh = 0,
}: {
  readonly siteName: string;
  readonly isAdmin?: boolean;
  readonly onVisibility?: (value: string | null) => void;
  readonly refresh?: number;
}) {
  const [grants, setGrants] = useState<SiteGrant[] | null>(null);
  const [owner, setOwner] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [subjectInput, setSubjectInput] = useState('');
  const [roleInput, setRoleInput] = useState<SiteGrantRole>('viewer');

  const latestRead = useRef(0);
  const reload = useCallback(async () => {
    const read = ++latestRead.current;
    setLoading(true);
    try {
      const res = await api.siteGrants(siteName);
      if (read !== latestRead.current) return;
      if (!Array.isArray(res.items))
        throw new Error('Could not read site grants.');
      setGrants(res.items);
      onVisibility?.(res.visibility);
      setOwner(res.owner);
      setVisibility(res.visibility);
      setError(null);
    } catch (err) {
      if (read !== latestRead.current) return;
      setGrants(null);
      setVisibility(null);
      onVisibility?.(null);
      setError(
        err instanceof Error ? err.message : 'Could not load site grants.',
      );
    } finally {
      if (read === latestRead.current) setLoading(false);
    }
  }, [siteName, onVisibility]);

  useEffect(() => {
    void reload();
  }, [reload, refresh]);

  const addGrant = async (subject: string, role: SiteGrantRole) => {
    setBusy(true);
    setError(null);
    try {
      await api.putSiteGrant(siteName, { subject, role });
      setSubjectInput('');
      await reload();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not grant site access.',
      );
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (subject: string, role: SiteGrantRole) => {
    setBusy(true);
    setError(null);
    try {
      await api.putSiteGrant(siteName, { subject, role });
      await reload();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not update site grant.',
      );
    } finally {
      setBusy(false);
    }
  };

  const removeGrant = async (subject: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteSiteGrant(siteName, subject);
      await reload();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not revoke site grant.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SiteGrantsView
      siteName={siteName}
      owner={owner}
      visibility={visibility}
      grants={grants}
      loading={loading}
      busy={busy || loading}
      error={error}
      canEdit={isAdmin && grants !== null}
      subjectInput={subjectInput}
      roleInput={roleInput}
      onSubjectInputChange={setSubjectInput}
      onRoleInputChange={setRoleInput}
      onAddGrant={(subject, role) => void addGrant(subject, role)}
      onChangeRole={(subject, role) => void changeRole(subject, role)}
      onRemoveGrant={(subject) => void removeGrant(subject)}
    />
  );
}
