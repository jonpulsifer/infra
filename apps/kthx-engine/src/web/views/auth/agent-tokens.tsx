import { KeyRound, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import type { AgentTokenListItem } from '../../../commands/agent-tokens.ts';
import type { PrincipalRole } from '../../../commands/types.ts';
import { command } from '../../client.ts';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { Input } from '../../ui/input.tsx';
import { SkeletonRows } from '../../ui/skeleton.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';

type Running =
  | { readonly kind: 'mint' }
  | { readonly kind: 'revoke'; readonly id: string };

export function AgentTokens() {
  const [tokens, setTokens] = useState<readonly AgentTokenListItem[] | null>(
    null,
  );
  const [minted, setMinted] = useState<string | null>(null);
  const [role, setRole] = useState<PrincipalRole>('admin');
  const [allowedAppsInput, setAllowedAppsInput] = useState('');
  const [allowedCommandsInput, setAllowedCommandsInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<Running | null>(null);

  const refresh = useCallback(async () => {
    const result = await command('listAgentTokens', {});
    if (!result.ok) {
      setError(result.failure.message);
      return;
    }
    setTokens(result.value.tokens);
  }, []);

  useEffect(() => {
    void refresh().catch(() => setError('Agent tokens could not be loaded.'));
  }, [refresh]);

  const act = async (next: Running, run: () => Promise<string | null>) => {
    setError(null);
    setRunning(next);
    try {
      const failure = await run();
      if (failure !== null) {
        setError(failure);
        return;
      }
      await refresh();
    } catch {
      setError('Agent tokens could not be changed.');
    } finally {
      setRunning(null);
    }
  };

  const onMint = () =>
    act({ kind: 'mint' }, async () => {
      const allowedApps = allowedAppsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const allowedCommands = allowedCommandsInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const result = await command('mintAgentToken', {
        role,
        ...(allowedApps.length > 0 ? { allowedApps } : {}),
        ...(allowedCommands.length > 0 ? { allowedCommands } : {}),
      });
      if (!result.ok) return result.failure.message;
      setMinted(result.value.token);
      return null;
    });

  const onRevoke = (id: string) =>
    act({ kind: 'revoke', id }, async () => {
      const result = await command('revokeAgentToken', { id });
      return result.ok ? null : result.failure.message;
    });

  return (
    <AgentTokensView
      tokens={tokens}
      minted={minted}
      error={error}
      running={running}
      role={role}
      allowedAppsInput={allowedAppsInput}
      allowedCommandsInput={allowedCommandsInput}
      onRoleChange={setRole}
      onAllowedAppsInputChange={setAllowedAppsInput}
      onAllowedCommandsInputChange={setAllowedCommandsInput}
      onMint={onMint}
      onRevoke={onRevoke}
      onDismissMinted={() => setMinted(null)}
    />
  );
}

function LastUsed({ token }: { readonly token: AgentTokenListItem }) {
  if (token.lastUsedAt === null) {
    return (
      <p className="mt-1 text-xs text-muted-foreground">
        Never used — nothing has presented this token.
      </p>
    );
  }
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span className="flex items-center gap-1">
        Last used <Timestamp at={token.lastUsedAt} />
      </span>
      {token.lastUsedIp === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <span>
            from <span className="font-mono">{token.lastUsedIp}</span> as
            reported
          </span>
        </>
      )}
      {token.lastUsedAgent === null ? null : (
        <>
          <span aria-hidden="true">·</span>
          <span
            className="max-w-[22rem] truncate font-mono"
            title={token.lastUsedAgent}
          >
            {token.lastUsedAgent}
          </span>
        </>
      )}
    </p>
  );
}

export function AgentTokensView({
  tokens,
  minted,
  error,
  running,
  role = 'admin',
  allowedAppsInput = '',
  allowedCommandsInput = '',
  onRoleChange,
  onAllowedAppsInputChange,
  onAllowedCommandsInputChange,
  onMint,
  onRevoke,
  onDismissMinted,
}: {
  readonly tokens: readonly AgentTokenListItem[] | null;
  readonly minted: string | null;
  readonly error: string | null;
  readonly running: Running | null;
  readonly role?: PrincipalRole;
  readonly allowedAppsInput?: string;
  readonly allowedCommandsInput?: string;
  readonly onRoleChange?: (role: PrincipalRole) => void;
  readonly onAllowedAppsInputChange?: (value: string) => void;
  readonly onAllowedCommandsInputChange?: (value: string) => void;
  readonly onMint: () => void;
  readonly onRevoke: (id: string) => void;
  readonly onDismissMinted: () => void;
}) {
  const scopeId = useId();
  return (
    <Card>
      <CardHeader>
        <KeyRound
          aria-hidden="true"
          className="mt-0.5 size-4 text-muted-foreground"
        />
        <div>
          <CardTitle>Agent tokens</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">
            Bearer tokens for the MCP endpoint at <code>/mcp</code>. They are
            not session cookies and a cookie will not work there: this is a
            credential meant to live in a config file, so it is a separate row
            you can revoke without signing yourself out. Every tool behind it is
            an act.
          </p>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {minted !== null && (
          <div
            role="alert"
            className="flex flex-col gap-2 rounded-sm border border-border bg-muted/40 p-3"
          >
            <p className="flex items-center gap-2 text-sm font-medium text-foreground">
              <TriangleAlert aria-hidden="true" className="size-4" />
              Copy this now — it is not shown again.
            </p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 font-mono text-xs break-all text-foreground">
                {minted}
              </code>
              <CopyButton value={minted} label="agent token" />
            </div>
            <Button
              size="sm"
              variant="ghost"
              className="self-start"
              onClick={onDismissMinted}
            >
              Done
            </Button>
          </div>
        )}

        {tokens === null ? (
          <SkeletonRows rows={2} />
        ) : tokens.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No agent tokens. Nothing can reach <code>/mcp</code> until one is
            minted.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {tokens.map((token) => (
              <li
                key={token.id}
                className="flex items-center gap-3 py-3 first:pt-0"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="font-mono text-xs text-foreground">
                      {token.id.slice(0, 8)}
                    </p>
                    {token.role ? (
                      <Badge tone="idle">{token.role}</Badge>
                    ) : null}
                    {token.allowedApps && token.allowedApps.length > 0 ? (
                      <Badge tone="idle" className="font-mono normal-case">
                        apps: {token.allowedApps.join(', ')}
                      </Badge>
                    ) : null}
                    {token.allowedCommands &&
                    token.allowedCommands.length > 0 ? (
                      <Badge tone="idle" className="font-mono normal-case">
                        cmds: {token.allowedCommands.join(', ')}
                      </Badge>
                    ) : null}
                  </div>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1">
                      Minted <Timestamp at={token.createdAt} />
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="flex items-center gap-1">
                      {token.expired ? 'Expired' : 'Expires'}{' '}
                      <Timestamp at={token.expiresAt} />
                    </span>
                  </p>
                  <LastUsed token={token} />
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={
                    running?.kind === 'revoke' && running.id === token.id
                  }
                  title="Revoke this agent token"
                  onClick={() => onRevoke(token.id)}
                >
                  <Trash2 aria-hidden="true" />
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="grid gap-2 rounded-sm border border-border p-3 sm:grid-cols-3">
          <label
            htmlFor={`${scopeId}-role`}
            className="grid gap-1 text-xs font-medium"
          >
            Role
            <select
              id={`${scopeId}-role`}
              aria-label="Token role"
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs"
              value={role}
              disabled={running !== null}
              onChange={(event) =>
                onRoleChange?.(event.target.value as PrincipalRole)
              }
            >
              <option value="admin">admin</option>
              <option value="deployer">deployer</option>
              <option value="viewer">viewer</option>
              <option value="member">member</option>
              <option value="none">none</option>
            </select>
          </label>
          <label
            htmlFor={`${scopeId}-apps`}
            className="grid gap-1 text-xs font-medium"
          >
            Allowed apps (optional)
            <Input
              id={`${scopeId}-apps`}
              aria-label="Allowed apps"
              placeholder="All apps (or comma-separated)"
              value={allowedAppsInput}
              disabled={running !== null}
              onChange={(event) =>
                onAllowedAppsInputChange?.(event.target.value)
              }
            />
          </label>
          <label
            htmlFor={`${scopeId}-cmds`}
            className="grid gap-1 text-xs font-medium"
          >
            Allowed commands (optional)
            <Input
              id={`${scopeId}-cmds`}
              aria-label="Allowed commands"
              placeholder="All commands for role"
              value={allowedCommandsInput}
              disabled={running !== null}
              onChange={(event) =>
                onAllowedCommandsInputChange?.(event.target.value)
              }
            />
          </label>
        </div>

        <Button
          className="self-start"
          variant="outline"
          disabled={running !== null}
          onClick={onMint}
        >
          <Plus aria-hidden="true" />
          {running?.kind === 'mint' ? 'Minting…' : 'Mint an agent token'}
        </Button>
      </CardContent>
    </Card>
  );
}
