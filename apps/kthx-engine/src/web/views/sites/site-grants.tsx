import { Plus, Trash2, Users } from 'lucide-react';
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useChoices } from '../../components/permission-picker.tsx';
import { SettingSelect } from '../../components/setting-select.tsx';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { Input } from '../../ui/input.tsx';
import { api } from '../mate/lib/api.ts';
import type { SiteGrant, SiteGrantRole } from '../mate/lib/types.ts';

const roles = [
  { value: 'viewer', title: 'Viewer', note: 'Read source files' },
  { value: 'editor', title: 'Editor', note: 'Read and deploy changes' },
  { value: 'admin', title: 'Admin', note: 'Manage access and delete the site' },
] as const;
function PrincipalPicker({
  value,
  onChange,
  disabled,
  excluded,
  label = 'Person, agent or automation',
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  excluded: readonly string[];
  label?: string;
}) {
  const { data, error } = useChoices(api.sitePrincipals);
  const [manual, setManual] = useState(false);
  const options =
    data?.items
      .filter((item) => !excluded.includes(item.value))
      .map((item) => ({
        ...item,
        label: `${item.meta} · ${item.label}`,
        meta: item.value,
      })) ?? [];
  return (
    <div className="grid min-w-[14rem] flex-1 gap-1 text-xs font-medium">
      {label}
      {manual || error ? (
        <Input
          type="email"
          required
          aria-label={`${label} login`}
          disabled={disabled}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <OptionSelector
          searchable
          fullWidth
          label={label}
          placeholder={
            !data
              ? 'Loading…'
              : options.length
                ? 'Choose identity…'
                : 'No more identities'
          }
          value={options.some((o) => o.value === value) ? value : ''}
          options={options}
          disabled={disabled}
          onValueChange={onChange}
        />
      )}
      {value && !manual && <span className="font-mono break-all">{value}</span>}
      {error ? (
        <span>Directory unavailable. Enter the login instead.</span>
      ) : (
        <button
          type="button"
          className="text-left text-muted-foreground underline"
          disabled={disabled}
          onClick={() => {
            onChange('');
            setManual(!manual);
          }}
        >
          {manual ? 'Choose from directory' : 'Other login'}
        </button>
      )}
    </div>
  );
}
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
  onTransferOwner,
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
  readonly onTransferOwner?: (owner: string) => Promise<boolean>;
  readonly onAddGrant?: (subject: string, role: SiteGrantRole) => void;
  readonly onChangeRole?: (subject: string, role: SiteGrantRole) => void;
  readonly onRemoveGrant?: (subject: string) => void;
}) {
  const [transferOpen, setTransferOpen] = useState(false);
  const [nextOwner, setNextOwner] = useState('');
  const newLogin = nextOwner.trim().toLowerCase();
  const canTransfer = /^[^\s@]+@[^\s@]+$/.test(newLogin) && newLogin !== owner;
  const closeTransfer = () => {
    setTransferOpen(false);
    setNextOwner('');
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = subjectInput.trim().toLowerCase();
    if (!trimmed || busy || grants?.some((g) => g.subject === trimmed)) return;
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
                {visibility
                  ? `, ${visibility === 'household' ? 'Internal · LAN or tailnet' : visibility === 'private' ? 'Private · owner and invited viewers' : visibility}`
                  : ''}
                )
              </>
            ) : null}
            .
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {visibility === 'private' && (
          <p className="text-sm text-muted-foreground">
            Only the signed-in owner and invited viewers can open this site.
            Grants still control access to source files and management tools.
          </p>
        )}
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
                    <SettingSelect
                      label={`Role for ${grant.subject}`}
                      value={grant.role}
                      options={roles}
                      disabled={busy}
                      onChange={(role) => onChangeRole(grant.subject, role)}
                    />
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
            <PrincipalPicker
              excluded={grants?.map((g) => g.subject) ?? []}
              value={subjectInput}
              disabled={busy}
              onChange={(v) => onSubjectInputChange?.(v)}
            />
            <SettingSelect
              label="Grant role"
              value={roleInput}
              options={roles}
              disabled={busy}
              onChange={(role) => onRoleInputChange?.(role)}
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={
                busy ||
                !subjectInput.trim() ||
                grants?.some(
                  (g) => g.subject === subjectInput.trim().toLowerCase(),
                )
              }
            >
              <Plus aria-hidden="true" className="size-3.5" />
              Grant access
            </Button>
          </form>
        ) : null}
        {canEdit && onTransferOwner ? (
          <div className="space-y-2 border-t border-border pt-3">
            {transferOpen ? (
              <form
                className="space-y-2"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (!busy && canTransfer && (await onTransferOwner(newLogin)))
                    closeTransfer();
                }}
              >
                <PrincipalPicker
                  label="New owner"
                  value={nextOwner}
                  onChange={setNextOwner}
                  disabled={busy}
                  excluded={owner ? [owner] : []}
                />
                <p className="text-xs text-muted-foreground">
                  The new owner gets admin access. The previous owner keeps any
                  explicit grants.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={busy || !canTransfer}
                  >
                    Transfer ownership
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={closeTransfer}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => setTransferOpen(true)}
              >
                Change owner
              </Button>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function SiteGrants({
  siteName,
  isAdmin = true,
  onVisibility,
  onOwnerChange,
  refresh = 0,
}: {
  readonly siteName: string;
  readonly isAdmin?: boolean;
  readonly onOwnerChange?: () => void;
  readonly onVisibility?: (value: string | null) => void;
  readonly refresh?: number;
}) {
  const [sharing, setSharing] = useState<{
    site: string;
    viewers: string[];
  } | null>(null);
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
      setSharing(res.viewers ? { site: siteName, viewers: res.viewers } : null);
      setGrants(res.items);
      onVisibility?.(res.visibility);
      setOwner(res.owner);
      setVisibility(res.visibility);
      setError(null);
    } catch (err) {
      if (read !== latestRead.current) return;
      setSharing(null);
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

  const transferOwner = async (owner: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.transferSiteOwner(siteName, owner);
      setOwner(result.owner);
      onOwnerChange?.();
      await reload();
      return true;
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not change site owner.',
      );
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addGrant = async (subject: string, role: SiteGrantRole) => {
    setBusy(true);
    setError(null);
    try {
      await api.putSiteGrant(siteName, { subject, role });
      setSubjectInput('');
      setRoleInput('viewer');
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

  const changeViewer = async (
    subject: string,
    invited: boolean,
    form?: HTMLFormElement,
  ) => {
    setBusy(true);
    setError(null);
    try {
      await api.setSiteViewer(siteName, subject, invited);
      form?.reset();
      await reload();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Could not change viewing access.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {sharing?.site === siteName && (
        <Card key={siteName}>
          <CardHeader>
            <CardTitle>Share private site</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Invite a household member by login, then send them the site link.
              This does not grant access to source files.
            </p>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const subject = String(
                  new FormData(form).get('viewer') ?? '',
                ).trim();
                if (subject) void changeViewer(subject, true, form);
              }}
            >
              <Input
                required
                name="viewer"
                type="email"
                aria-label="Viewer login"
                placeholder="Email address"
                disabled={busy || loading}
              />
              <Button type="submit" disabled={busy || loading}>
                Invite viewer
              </Button>
            </form>
            {sharing.viewers.map((subject) => (
              <div
                key={subject}
                className="flex items-center justify-between gap-2"
              >
                <span className="break-all text-sm">{subject}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || loading}
                  onClick={() => void changeViewer(subject, false)}
                >
                  Revoke viewing
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      <SiteGrantsView
        key={siteName}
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
        onTransferOwner={isAdmin ? transferOwner : undefined}
        onAddGrant={(subject, role) => void addGrant(subject, role)}
        onChangeRole={(subject, role) => void changeRole(subject, role)}
        onRemoveGrant={(subject) => void removeGrant(subject)}
      />
    </>
  );
}
